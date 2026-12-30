import type { ApprovalDecision } from '@harness/contracts'
import type {
  PermissionOptionKind,
  RequestPermissionParams,
  ToolCallFields,
  ToolKind,
} from './protocol.js'
import { pathsOfToolCall } from './workspace-paths.js'

/**
 * Choosing which option to send back when the user answers a permission
 * request.
 *
 * This is the highest-consequence mapping in the adapter: it converts a human
 * "no" into a wire value, and getting it wrong authorises something nobody
 * agreed to. It is a pure function so it can be tested directly, and it never
 * crosses from allow to reject or back.
 */

export type PermissionOption = NonNullable<RequestPermissionParams['options']>[number]

const DECISION_TO_KIND = {
  approve: 'allow_once',
  'approve-session': 'allow_always',
  deny: 'reject_once',
  abort: 'reject_once',
} satisfies Record<ApprovalDecision, PermissionOptionKind>

export function optionFor(
  options: readonly PermissionOption[],
  decision: ApprovalDecision,
): string | undefined {
  const wanted = DECISION_TO_KIND[decision]

  const exact = options.find((option) => option.kind === wanted)
  if (exact?.optionId) return exact.optionId

  // A session grant may be narrowed to one use, never the other way round.
  if (decision === 'approve-session') {
    return options.find((option) => option.kind === 'allow_once' && option.optionId)?.optionId
  }
  return undefined
}

/**
 * Infer the effective tool kind when an agent (such as Kimi 1.5 on WriteFile)
 * omits `kind` while sending diff content. A call that names a command runs it, whatever
 * diff comes with it: taken for an edit, Auto would allow it without a question.
 */
export function effectiveToolKind(
  call: Pick<ToolCallFields, 'kind' | 'content' | 'rawInput'>,
): ToolKind | undefined {
  if (call.kind) return call.kind
  if (commandOf(call.rawInput)) return undefined
  if (call.content?.some((entry) => entry.type === 'diff')) return 'edit'
  return undefined
}

/**
 * What "Always this session" allows where the agent offers no such answer itself, and would ask
 * the same again: exactly this once more. A change of a file is one more change of that file;
 * anything else has to be given the same input. Undefined where the call does not say enough.
 */
export function grantOf(call: ToolCallFields): string | undefined {
  const kind = effectiveToolKind(call)
  const paths = [...new Set(pathsOfToolCall(call))].sort()
  if (kind === 'edit' || kind === 'delete' || kind === 'move')
    return paths.length > 0 ? JSON.stringify([kind, paths]) : undefined
  // A title alone may be cut ("npm run bui...h --all"), and then stands for many commands.
  if (call.rawInput === undefined && (!call.title?.trim() || /\.{3}|…/.test(call.title)))
    return undefined
  return JSON.stringify([kind ?? '', askedFor(call), call.rawInput ?? null])
}

const SENSITIVE_KEY =
  /(?:password|passwd|secret|token|api[-_]?key|authorization|credential|private[-_]?key|cookie|access[-_]?key|bearer)/i
const EXACT_SENSITIVE_KEY = /^auth$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Words of a command line, however the agent sends them: text, a list, a number among them. */
function wordsOf(value: unknown): string {
  return (Array.isArray(value) ? value : [value])
    .filter((one) => ['string', 'number', 'boolean'].includes(typeof one))
    .join(' ')
    .trim()
}

/** The command a call's input names, with its arguments where they come apart from it. */
export function commandOf(rawInput: unknown): string | undefined {
  if (!isRecord(rawInput)) return undefined
  const input =
    !wordsOf(rawInput['command']) && isRecord(rawInput['tool_input'])
      ? rawInput['tool_input']
      : rawInput
  const command = wordsOf(input['command'])
  if (!command) return undefined
  return [command, Array.isArray(input['args']) ? wordsOf(input['args']) : '']
    .filter(Boolean)
    .join(' ')
}

type MaskedValue =
  string | number | boolean | null | undefined | MaskedValue[] | { [key: string]: MaskedValue }

function maskSensitive(value: unknown): MaskedValue {
  if (Array.isArray(value)) return value.map((entry) => maskSensitive(entry))
  if (isRecord(value)) {
    const masked: { [key: string]: MaskedValue } = {}
    for (const [key, entry] of Object.entries(value)) {
      if (
        (SENSITIVE_KEY.test(key) || EXACT_SENSITIVE_KEY.test(key)) &&
        entry !== undefined &&
        entry !== null &&
        entry !== ''
      ) {
        masked[key] = '[REDACTED]'
      } else {
        masked[key] = maskSensitive(entry)
      }
    }
    return masked
  }
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  ) {
    return value
  }
  return undefined
}

function compactArgs(rawInput: unknown): string {
  const payload = isRecord(rawInput) && 'tool_input' in rawInput ? rawInput['tool_input'] : rawInput
  if (payload === undefined || payload === null) return ''
  if (typeof payload !== 'object') return ''
  const serialized = JSON.stringify(maskSensitive(payload))
  return serialized && serialized !== '{}' && serialized !== '[]' ? serialized : ''
}

function permissionContentText(content: ToolCallFields['content']): string {
  if (!content?.length) return ''
  return content
    .flatMap((entry) =>
      entry.type === 'content' &&
      (entry.content?.type === undefined || entry.content.type === 'text') &&
      entry.content?.text?.trim()
        ? [entry.content.text.trim()]
        : [],
    )
    .join('\n')
}

/** Whether words give something as what is asked for, and do not only mention it: in backticks,
    or as the end of a line's own ("Run: make"). */
const gives = (words: string, asked: string): boolean =>
  words.includes(`\`${asked}\``) ||
  words.split('\n').some((line) => line.replace(/^.*:\s+/, '').trim() === asked)

/** Whether words say what is asked for. One word of it, such as "make", can stand in a sentence
    by chance; an address can not. */
function names(words: string, asked: string): boolean {
  if (!words.includes(asked)) return false
  if (/\s/.test(asked) || gives(words, asked)) return true
  return (
    /^https?:\/\//.test(asked) &&
    words.split(/\s+/).some((one) => one.replace(/[.,;:!?)]+$/, '') === asked)
  )
}

/** Whether a text says the whole command of a title. One that is only mentioned ("why npm test
    fails") is not said: twice on the card does no harm, left out it does. A title cut in its middle ("npm run bui...h --all")
    counts by its two ends, when they are long enough to tell. */
function saysTitle(text: string, title: string): boolean {
  // "Shell: npm test" is the tool's name in front of the command.
  const bare = title.replace(/^\w+:\s+/, '')
  if (gives(text, title) || gives(text, bare)) return true
  const ends = bare.split(/\.{3}|…/).map((end) => end.trim())
  return ends.length > 1 && ends.every((end) => end.length >= 12 && text.includes(end))
}

/** The files a text does not name, also where it names them inside JSON. */
const unnamed = (paths: readonly string[], text: string) =>
  paths.filter((path) => !text.includes(path) && !text.includes(JSON.stringify(path).slice(1, -1)))

/**
 * What a permission request asks for, never empty. An edit is asked by the files it names:
 * its title is often only the tool's name ("write"). Commands prefer the full `rawInput.command`
 * or permission text content over a potentially truncated title. Non-file, non-execute tools
 * (such as MCP calls) append compact JSON arguments with sensitive fields masked so the user
 * never approves a call blind. The agent's own words about a call stand under it, never in its
 * place: they may leave out what it is given. So do the files it names besides.
 */
export function askedFor(call: ToolCallFields): string {
  const kind = effectiveToolKind(call)
  const title = call.title?.trim()
  const paths = [...new Set(pathsOfToolCall(call))]
  const files = paths.join(', ')
  const fileWork = kind === 'edit' || kind === 'delete' || kind === 'move'
  if (kind === 'edit' && files) return files

  const command = commandOf(call.rawInput)
  const contentText = permissionContentText(call.content)
  const argsJson = compactArgs(call.rawInput)

  if (!fileWork) {
    if (kind === 'execute') {
      const changed = (call.content ?? []).flatMap((entry) =>
        entry.type === 'diff' && entry.path ? [entry.path] : [],
      )
      if (command) return [command, ...unnamed(changed, command)].join('\n')
      if (title && !saysTitle(contentText, title))
        return [title, contentText].filter(Boolean).join('\n')
      if (contentText) return contentText
    } else {
      const lines = (asked: string, said = names(contentText, asked)) => {
        const text = [said ? '' : asked, contentText].filter(Boolean).join('\n')
        return [text, ...unnamed(paths, text)].join('\n')
      }
      if (!kind && command) return lines(command, contentText === command)
      const named = title || (contentText ? '' : undefined)
      if (named !== undefined)
        return lines(argsJson && !named.includes(argsJson) ? `${named} ${argsJson}`.trim() : named)
    }
  }

  if (title) {
    const left = unnamed(paths, title)
    return left.length > 0 ? `${title}: ${left.join(', ')}` : title
  }
  if (command) return command
  if (files) return files
  return [kind ?? 'tool', ...(argsJson ? [argsJson] : [])].join(' ')
}

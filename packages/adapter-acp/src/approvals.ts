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
 * omits `kind` while sending diff content.
 */
export function effectiveToolKind(
  call: Pick<ToolCallFields, 'kind' | 'content'>,
): ToolKind | undefined {
  if (call.kind) return call.kind
  if (call.content?.some((entry) => entry.type === 'diff')) return 'edit'
  return undefined
}

const SENSITIVE_KEY =
  /(?:password|passwd|secret|token|api[-_]?key|authorization|credential|private[-_]?key|cookie|access[-_]?key|bearer)/i
const EXACT_SENSITIVE_KEY = /^auth$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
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

/**
 * What a permission request asks for, never empty. An edit is asked by the files it names:
 * its title is often only the tool's name ("write"). Commands prefer the full `rawInput.command`
 * or permission text content over a potentially truncated title. Non-file, non-execute tools
 * (such as MCP calls) append compact JSON arguments with sensitive fields masked so the user
 * never approves a call blind.
 */
export function askedFor(call: ToolCallFields): string {
  const kind = effectiveToolKind(call)
  const title = call.title?.trim()
  const files = [...new Set(pathsOfToolCall(call))].join(', ')
  const fileWork = kind === 'edit' || kind === 'delete' || kind === 'move'
  if (kind === 'edit' && files) return files

  const input = isRecord(call.rawInput) ? call.rawInput : undefined
  const command =
    nonEmptyString(input?.['command']) ??
    (isRecord(input?.['tool_input']) ? nonEmptyString(input['tool_input']['command']) : undefined)
  const contentText = permissionContentText(call.content)
  const argsJson = compactArgs(call.rawInput)

  if (!fileWork) {
    if (kind === 'execute') {
      if (command) return command
      if (contentText) return contentText
      if (title) return title
    } else {
      if (contentText) return contentText
      if (!kind && command) return command
      if (title) return argsJson && !title.includes(argsJson) ? `${title} ${argsJson}` : title
    }
  }

  if (title) return title
  if (command) return command
  if (files) return files
  return [kind ?? 'tool', ...(argsJson ? [argsJson] : [])].join(' ')
}

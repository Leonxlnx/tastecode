import { isAbsolute, relative, resolve } from 'node:path'
import type { DomainEvent, Item, Usage } from '@harness/contracts'
import { JsonRpcValueSchema } from '@harness/proc'
import { existsOnThisComputer } from '@harness/proc/network-links'
import { z } from 'zod'

/**
 * The Claude Code stream-json envelope, as the binary actually emits it.
 *
 * Typed by hand from observed output rather than from a published schema —
 * unlike Codex, there is no generator. That makes this the fragile end of the
 * adapter, so every field is optional and anything unrecognised becomes an
 * `unknown` item instead of throwing. Verified against claude-code 2.1.220.
 */

const JsonObjectSchema = z.record(z.string(), JsonRpcValueSchema)
const ResultTextSchema = z.object({ text: z.string() })
const ContentBlockSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: JsonObjectSchema.optional(),
  tool_use_id: z.string().optional(),
  // A string or block array for tool results, an object for server-tool errors: read it
  // when it is needed so one unfamiliar block cannot reject the whole message.
  content: z.unknown().optional(),
  is_error: z.boolean().optional(),
})
const ClaudeUsageSchema = z.object({
  input_tokens: z.number().optional(),
  output_tokens: z.number().optional(),
  cache_read_input_tokens: z.number().optional(),
  cache_creation_input_tokens: z.number().optional(),
})
export const ClaudeEventSchema = z.object({
  type: z.string().optional(),
  subtype: z.string().optional(),
  session_id: z.string().optional(),
  uuid: z.string().optional(),
  message: z
    .object({
      id: z.string().optional(),
      role: z.string().optional(),
      model: z.string().optional(),
      content: z.array(ContentBlockSchema).optional(),
      usage: ClaudeUsageSchema.optional(),
    })
    .optional(),
  result: z.string().optional(),
  is_error: z.boolean().optional(),
  duration_ms: z.number().optional(),
  total_cost_usd: z.number().optional(),
  usage: ClaudeUsageSchema.optional(),
  tool_use_result: z.unknown().optional(),
})

export type ClaudeEvent = z.infer<typeof ClaudeEventSchema>
type ContentBlock = z.infer<typeof ContentBlockSchema>
type ClaudeUsage = z.infer<typeof ClaudeUsageSchema>

/** Tools whose call is really a shell command, so it reads as one. */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
/** Tools that write to disk. */
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])
/** The call that ends plan mode, carrying the plan. */
export const PLAN_TOOL = 'ExitPlanMode'
/** Claude Code's own way to call its person: a notification of its terminal, or of its phone app. */
export const PING_TOOL = 'PushNotification'
/** The call a ping is sent as, whichever tool it came from. */
export const PING_CALL = 'ping_user'

/**
 * Translate one envelope into domain events.
 *
 * Returns a list because a single assistant message can carry text, thinking
 * and several tool calls at once — Claude Code batches where Codex streams.
 *
 * `tools` remembers each call by its tool_use id so the result that follows
 * lands on the same item: the call turns from started into completed (or
 * failed) with its output attached, the way the saved-history replay already
 * reads. Without the map a result has nothing to attach to and stands alone.
 */
export function toDomainEvents(
  event: ClaudeEvent,
  turnId: string,
  tools?: Map<string, Item>,
): DomainEvent[] {
  const at = Date.now()

  if (event.type === 'assistant' && event.message?.content) {
    return event.message.content.flatMap((block, index) => {
      const id = assistantBlockId(event, block, index, at)
      const item = blockToItem(block, id, turnId, at)
      if (!item) return []
      if (block.type === 'tool_use' && block.id && tools) {
        tools.set(block.id, item)
        return [{ type: 'item.completed' as const, item: { ...item, status: 'started' } }]
      }
      return [{ type: 'item.completed' as const, item }]
    })
  }

  if (event.type === 'user' && event.message?.content) {
    // Tool results come back as user messages. They belong to the tool call
    // that produced them, not to a new exchange, so they are not rendered as
    // the user speaking.
    return event.message.content.flatMap((block) => {
      if (block.type !== 'tool_result') return []
      const text = flattenContent(block.content)
      const call = block.tool_use_id ? tools?.get(block.tool_use_id) : undefined
      if (call && block.tool_use_id) {
        tools?.delete(block.tool_use_id)
        const done = completedCall(call, text, block.is_error)
        return [
          {
            type: 'item.completed' as const,
            item: block.is_error
              ? done
              : movedToBackground(
                  writtenOver(done, text, event.tool_use_result),
                  event.tool_use_result,
                ),
          },
        ]
      }
      if (!text) return []
      return [
        {
          type: 'item.completed' as const,
          item: {
            id: `${block.tool_use_id ?? at}-result`,
            turnId,
            type: block.is_error ? ('error' as const) : ('tool_call' as const),
            status: 'completed' as const,
            text,
            createdAt: at,
          },
        },
      ]
    })
  }

  return []
}

function assistantBlockId(
  event: ClaudeEvent,
  block: ContentBlock,
  index: number,
  fallback: number,
): string {
  if (block.type === 'tool_use') {
    if (block.id) return `${block.id}-call`
  }
  return `${event.message?.id ?? event.uuid ?? fallback}-${block.type}-${index}`
}

function blockToItem(
  block: ContentBlock,
  id: string,
  turnId: string,
  at: number,
): Item | undefined {
  const base = { id, turnId, status: 'completed' as const, createdAt: at }

  switch (block.type) {
    case 'text': {
      return block.text
        ? { ...base, type: 'message', role: 'assistant', text: block.text }
        : undefined
    }

    case 'thinking': {
      return block.thinking ? { ...base, type: 'reasoning', text: block.thinking } : undefined
    }

    case 'tool_use':
      return { ...base, ...toolUseItemFields(block.name ?? 'tool', block.input ?? {}) }

    default:
      return undefined
  }
}

type ToolInput = Record<string, unknown>

/** The time Claude Code gives a shell command, where that is known: what the call names, or its
    setting. With neither it is nobody's to say here: the documented two minutes can be set to
    something else in Claude's own settings file, and a command that works on is then called late. */
function shellTimeout(named: unknown): { timeoutMs?: number } {
  const ms = [named, process.env['BASH_DEFAULT_TIMEOUT_MS']].map(Number).find((one) => one > 0)
  return ms === undefined ? {} : { timeoutMs: ms }
}

/**
 * What a tool_use block contributes to its item. Shell tools read as a
 * command, edit tools as a file change carrying the edit as a unified diff,
 * and everything else as a tool call whose text names the tool on the first
 * line and carries its input as one JSON line — the transcript's convention
 * for every provider.
 */
export function toolUseItemFields(
  name: string,
  input: ToolInput,
):
  | {
      type: 'command'
      command: string
      purpose?: string
      timeoutMs?: number
      background?: boolean
    }
  | { type: 'file_change'; path: string; text?: string; linesAdded?: number; linesRemoved?: number }
  | { type: 'plan'; text: string }
  | { type: 'tool_call'; text: string } {
  // Plan mode hands its plan over as this call's input (claude 2.1.332); streamed, the call
  // starts with no input yet, and the full message carries the plan.
  if (name === PLAN_TOOL) {
    return { type: 'plan', text: typeof input['plan'] === 'string' ? input['plan'] : '' }
  }
  if (SHELL_TOOLS.has(name)) {
    // Streamed, the call starts before its command arrives: no command yet, never the
    // tool's own name in its place (a row read "Run Bash" until the command came).
    const command = input['command']
    if (typeof command !== 'string') return { type: 'command', command: '' }
    // Claude says with each command what it is for ("Run the tests of the task list").
    const about = input['description']
    const purpose = typeof about === 'string' ? about.trim() : ''
    const ran = { type: 'command' as const, command, ...(purpose ? { purpose } : {}) }
    // One sent to the background answers at once and has no limit.
    if (input['run_in_background'] === true) return { ...ran, background: true }
    return { ...ran, ...shellTimeout(input['timeout']) }
  }
  if (EDIT_TOOLS.has(name)) {
    const path = String(input['file_path'] ?? input['notebook_path'] ?? '')
    // A Write whose text hasn't arrived yet (its input still streams) is a new file until
    // shown otherwise: its row says Write from the start, not a bare Edit.
    const diff =
      editDiff(name, path, input) ??
      (name === 'Write' && typeof input['content'] !== 'string' ? newFileDiff(path) : undefined)
    return {
      type: 'file_change',
      path,
      ...(diff
        ? {
            text: diff,
            linesAdded: diff.split('\n').filter((line) => /^\+(?!\+\+ )/.test(line)).length,
            linesRemoved: diff.split('\n').filter((line) => /^-(?!-- )/.test(line)).length,
          }
        : {}),
    }
  }
  if (name === PING_TOOL) {
    const { message } = input
    return {
      type: 'tool_call',
      text:
        typeof message === 'string' ? `${PING_CALL}\n${JSON.stringify({ message })}` : PING_CALL,
    }
  }
  const argumentLine = Object.keys(input).length ? JSON.stringify(input) : undefined
  return { type: 'tool_call', text: argumentLine ? `${name}\n${argumentLine}` : name }
}

/**
 * What of a tool's result is worth showing under its row. Two of Claude Code's tools answer
 * with words meant only for the model (captured from claude 2.1.3xx): AskUserQuestion repeats
 * the question and its answer ("Your questions have been answered: ... You can now continue
 * with these answers in mind."), which the question's own row already shows; Skill says
 * "Launching skill: <name>", which its row's name already says. Anything else, and any
 * failure, is kept as it came.
 */
export function shownResult(call: Item | undefined, output: string, failed?: boolean): string {
  if (failed || call?.type !== 'tool_call') return output
  const name = (call.text ?? '').split('\n', 1)[0]
  if (name === 'AskUserQuestion' && /^Your questions? (has|have) been answered/.test(output))
    return ''
  // Whether Claude Code's own push went out; the app's notification is another.
  if (name === PING_CALL) return ''
  if (name === 'Skill') return output.replace(/^Launching skill: .*(\n|$)/, '').trim()
  return output
}

/** A failed command's result starts with its exit code ("Exit code 1", then what it printed). */
export function exitCodeIn(output: string): number | undefined {
  const code = /^Exit code (\d+)(?:\r?\n|$)/.exec(output)?.[1]
  return code ? Number(code) : undefined
}

/** A tool call whose result arrived: same item, finished, output attached. */
function completedCall(call: Item, rawOutput: string, failed: boolean | undefined): Item {
  const output = shownResult(call, rawOutput, failed)
  // The plan is what the call carried. Its result only says whether plan mode ended, which a
  // plan turn refuses on purpose so the user decides: the plan stays as it was handed over.
  if (call.type === 'plan') return { ...call, status: 'completed' }
  const status = failed ? 'failed' : 'completed'
  if (call.type === 'command') {
    const exitCode = failed ? exitCodeIn(output) : undefined
    return {
      ...call,
      status,
      ...(output ? { text: output } : {}),
      ...(exitCode === undefined ? {} : { exitCode }),
    }
  }
  if (call.type === 'file_change') {
    // The edit itself is the diff already on the item; a success message adds
    // nothing, but an error explains why the file did not change.
    return {
      ...call,
      status,
      ...(failed && output ? { text: [call.text, output].filter(Boolean).join('\n\n') } : {}),
    }
  }
  return { ...call, status, ...(output ? { text: `${call.text ?? ''}\n${output}` } : {}) }
}

/** Claude Code's steps meant only for the model, which get no row: ToolSearch loads a
    deferred tool's schema before its first use (claude 2.1.3xx; a plan turn showed "Find
    tools  Exit plan mode"). */
const MODEL_ONLY_TOOLS = new Set(['ToolSearch'])

export function isModelOnlyCall(item: Item): boolean {
  if (item.type !== 'tool_call') return false
  return MODEL_ONLY_TOOLS.has((item.text ?? '').split('\n', 1)[0]!.trim())
}

/** The call Claude Code's own plan file is sent as (its row: "Write the plan"). */
export const PLAN_FILE_CALL = 'plan_file'

/**
 * Plan mode writes its plan to a file of its own in the account's folder
 * (`<config>/plans/<name>.md`, fixtures/plan-mode-claude-2.1.332.jsonl), not to the project:
 * that change is sent as a call that names the file and carries what was written, so it is
 * neither counted as an edit nor listed with the turn's changed files.
 */
export function asPlanFile(item: Item, plansFolder: string): Item {
  if (item.type !== 'file_change' || !item.path || !plansFolder) return item
  const inside = relative(plansFolder, item.path)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return item
  const written = (item.text ?? '')
    .split('\n')
    .filter((line) => /^\+(?!\+\+ )/.test(line))
    .map((line) => line.slice(1))
    .join('\n')
  const { path: file, text: _text, linesAdded: _added, linesRemoved: _removed, ...rest } = item
  const call = `${PLAN_FILE_CALL}\n${JSON.stringify({ file_path: file })}`
  return { ...rest, type: 'tool_call', text: written ? `${call}\n${written}` : call }
}

/** A Write's call cannot tell a new file from one it replaced, so its diff starts as new. */
const NEW_FILE_HEADER = '\n--- /dev/null\n'

/**
 * A finished Write whose result says it replaced a file that was there: its diff then names
 * the old side as the file, not /dev/null, so the chat does not call it new. The result
 * says so as `tool_use_result.type` "update" ("create" for a new file) or in its words ("The
 * file ... has been updated successfully"; a new file's are "File created successfully at",
 * fixtures/plan-mode-claude-2.1.332.jsonl). Anything else leaves the item as it was.
 */
export function writtenOver(item: Item, output: string, result: unknown): Item {
  if (item.type !== 'file_change' || !item.path || !item.text?.includes(NEW_FILE_HEADER))
    return item
  const kind =
    result && typeof result === 'object' ? (result as Record<string, unknown>)['type'] : undefined
  const updated =
    kind === 'update' ||
    (kind === undefined && /^The file .+ has been updated successfully/.test(output))
  if (!updated) return item
  return { ...item, text: item.text.replace(NEW_FILE_HEADER, `\n--- a/${item.path}\n`) }
}

/**
 * A command that began in front and was moved to the background while it ran, by the user or at
 * its time limit: its result names the task (`backgroundTaskId` in the SDK's BashOutput, which
 * also says that such a command does not change the session's folder).
 */
export function movedToBackground(item: Item, result: unknown): Item {
  if (item.type !== 'command' || item.background) return item
  const task =
    result && typeof result === 'object'
      ? (result as Record<string, unknown>)['backgroundTaskId']
      : undefined
  return typeof task === 'string' && task ? { ...item, background: true } : item
}

/**
 * A new file with no lines yet: the header of a creation and one empty hunk, so a reader of
 * the diff sees a file being created (and counts nothing) while a Write's text still streams.
 */
export function newFileDiff(path: string): string {
  return ['--- /dev/null', `+++ ${path ? `b/${path}` : '/dev/null'}`, '@@ -0,0 +0,0 @@'].join('\n')
}

/**
 * Whether a Write whose path has just streamed in creates its file: true unless the file is
 * there already (then the Write is an edit of it). Read once per Write, and only on this
 * computer: the tool named the path.
 */
export function writesNewFile(file: string, cwd: string): boolean {
  const full = isAbsolute(file) ? file : cwd ? resolve(cwd, file) : ''
  return !full || !existsOnThisComputer(full, cwd || undefined)
}
/** The edit tools describe a change as strings; the transcript wants a diff. */
function editDiff(name: string, path: string, input: ToolInput): string | undefined {
  const lines = (value: unknown) =>
    typeof value === 'string' ? value.replace(/\n$/, '').split('\n') : []
  const hunks: Array<{ removed: string[]; added: string[] }> = []
  if (name === 'Write') {
    hunks.push({ removed: [], added: lines(input['content']) })
  } else if (name === 'Edit') {
    hunks.push({ removed: lines(input['old_string']), added: lines(input['new_string']) })
  } else if (name === 'MultiEdit' && Array.isArray(input['edits'])) {
    for (const edit of input['edits'] as unknown[]) {
      const change = edit as Record<string, unknown>
      hunks.push({ removed: lines(change['old_string']), added: lines(change['new_string']) })
    }
  } else if (name === 'NotebookEdit') {
    hunks.push({
      removed: [],
      added: input['edit_mode'] === 'delete' ? [] : lines(input['new_source']),
    })
  }
  const body = hunks
    .filter((hunk) => hunk.removed.length > 0 || hunk.added.length > 0)
    .flatMap(({ removed, added }) => [
      `@@ -${removed.length ? `1,${removed.length}` : '0,0'} +${added.length ? `1,${added.length}` : '0,0'} @@`,
      ...lineDiff(removed, added),
    ])
  if (body.length === 0) return undefined
  return [
    `diff --git a/${path} b/${path}`,
    name === 'Write' ? '--- /dev/null' : `--- a/${path}`,
    `+++ b/${path}`,
    ...body,
  ].join('\n')
}

/** Above this many line pairs an edit's two sides are shown whole, one removed and one added. */
const LINE_DIFF_LIMIT = 250_000

/**
 * An edit's old and new text as diff lines: a line both sides keep stays a kept line, so the
 * counts say what the change really does (an Edit that changes one of two lines and adds a
 * third is +2 −1, as the turn's own change says afterwards, not +3 −2).
 */
function lineDiff(before: string[], after: string[]): string[] {
  const whole = () => [...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)]
  if (before.length === 0 || after.length === 0 || before.length * after.length > LINE_DIFF_LIMIT)
    return whole()
  // Longest common run of lines, from the end, so the walk below goes forwards.
  const width = after.length + 1
  const kept = new Uint32Array((before.length + 1) * width)
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      kept[i * width + j] =
        before[i] === after[j]
          ? kept[(i + 1) * width + j + 1]! + 1
          : Math.max(kept[(i + 1) * width + j]!, kept[i * width + j + 1]!)
  const lines: string[] = []
  let i = 0
  let j = 0
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      lines.push(` ${before[i]}`)
      i++
      j++
    } else if (kept[(i + 1) * width + j]! >= kept[i * width + j + 1]!) lines.push(`-${before[i++]}`)
    else lines.push(`+${after[j++]}`)
  }
  while (i < before.length) lines.push(`-${before[i++]}`)
  while (j < after.length) lines.push(`+${after[j++]}`)
  return lines
}

/** Tool results are sometimes a string, sometimes a content-block array. */
function flattenContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part: unknown) =>
      typeof part === 'string' ? part : (ResultTextSchema.safeParse(part).data?.text ?? ''),
    )
    .join('')
    .trim()
}

/**
 * What one request held in context: everything it read, cached or not, plus
 * what it wrote. Claude Code's own context meter counts the same.
 */
export function contextTokens(usage: ClaudeUsage | undefined): number {
  if (!usage) return 0
  return (
    (usage.input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.output_tokens ?? 0)
  )
}

const MODEL_ID_SUFFIXES = /(?:\[1m\]|-\d{8})+$/

/**
 * The context window of `model`, from a result's per-model usage. Keys can
 * carry a `[1m]` or snapshot-date suffix the message's model id lacks, so
 * they are compared without one. A result with a single model needs no match.
 */
export function modelContextWindow(
  modelUsage: Readonly<Record<string, { contextWindow?: number }>> | undefined,
  model: string | undefined,
): number | undefined {
  const entries = Object.entries(modelUsage ?? {})
  const base = model?.replace(MODEL_ID_SUFFIXES, '')
  const matches = base ? entries.filter(([key]) => key.replace(MODEL_ID_SUFFIXES, '') === base) : []
  const candidates = matches.length > 0 ? matches : entries.length === 1 ? entries : []
  const windows = candidates
    .map(([, usage]) => usage.contextWindow)
    .filter((window): window is number => typeof window === 'number' && window > 0)
  return windows.length > 0 ? Math.max(...windows) : undefined
}

/**
 * A context reading of its own: no accounting counters, the shape ACP's
 * context reports have, so session totals never count it.
 */
export function contextUsage(tokens: number, contextWindow: number, model?: string): Usage {
  return {
    ...(model ? { model } : {}),
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: tokens,
    contextWindow,
  }
}
export function toUsage(usage: ClaudeUsage | undefined, costUsd?: number): Usage | undefined {
  if (!usage) return undefined
  const input = usage.input_tokens ?? 0
  const output = usage.output_tokens ?? 0
  const cached = usage.cache_read_input_tokens ?? 0
  return {
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
    // Claude Code does not report reasoning tokens separately.
    reasoningTokens: 0,
    totalTokens: input + output + cached + (usage.cache_creation_input_tokens ?? 0),
    inputIncludesCached: false,
    ...(!(costUsd === undefined) ? { costUsd } : {}),
  }
}

import type { Item } from '@harness/contracts'
import { readableApiError } from './api-error.js'
import { splitAttachedFilePaths, type SavedPromptParts } from '@harness/proc/attached-files'
import {
  exitCodeIn,
  movedToBackground,
  shownResult,
  toolUseItemFields,
  writtenOver,
} from './events.js'

export type SavedRecord = Record<string, unknown>

export function object(value: unknown): SavedRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as SavedRecord)
    : {}
}

export function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function contentBlocks(row: SavedRecord): SavedRecord[] {
  const content = object(row.message).content
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content.map(object) : []
}

// Claude Code saves a Stop as a user row holding only one of these texts, and shows
// that row as a notice on the interrupted turn rather than as a prompt.
const INTERRUPT_MARKERS = new Set([
  '[Request interrupted by user]',
  '[Request interrupted by user for tool use]',
])

export function isInterruptMarker(row: SavedRecord): boolean {
  const blocks = contentBlocks(row).filter((block) => block.type !== 'tool_result')
  return (
    row.type === 'user' &&
    blocks.length > 0 &&
    blocks.every(
      (block) => block.type === 'text' && INTERRUPT_MARKERS.has(string(block.text) ?? ''),
    )
  )
}

// Claude Code saves a slash command it ran (a skill, a custom command, a name it does
// not know) as a user row of these tags instead of the text that was typed:
//   <command-name>/name</command-name>
//   <command-message>name</command-message>
//   <command-args>the rest of the prompt</command-args>
// Older versions put the message tag first. Captured from claude 2.1.296.
const COMMAND_TAG = /<(command-name|command-message|command-args)>([\s\S]*?)<\/\1>/g
// What a local command printed, saved as a user row of its own after the command.
const COMMAND_OUTPUT =
  /^\s*<(local-command-stdout|local-command-stderr|command-stdout|command-stderr)>([\s\S]*)<\/\1>\s*$/

/** The only text of a user row, or undefined when it holds anything else. */
function soleText(row: SavedRecord): string | undefined {
  if (row.type !== 'user') return undefined
  const blocks = contentBlocks(row)
  return blocks.length === 1 && blocks[0]!.type === 'text' ? string(blocks[0]!.text) : undefined
}

// A shell command typed after "!" and what it printed, each a user row of its own.
const SHELL_INPUT = /^\s*<bash-input>([\s\S]*)<\/bash-input>\s*$/
const SHELL_OUTPUT =
  /^\s*<bash-stdout>([\s\S]*?)<\/bash-stdout>\s*(?:<bash-stderr>([\s\S]*)<\/bash-stderr>)?\s*$/

/** `/name args` for a saved slash-command row: what the user typed and TasteCode sent. */
export function slashCommandPrompt(row: SavedRecord): string | undefined {
  const text = soleText(row)
  const shell = SHELL_INPUT.exec(text ?? '')?.[1]!.trim()
  if (shell) return `! ${shell}`
  if (!text?.trimStart().startsWith('<command-')) return undefined
  const tags = new Map<string, string>()
  // The row must be these tags and nothing else, so a prompt that only quotes one stays text.
  const rest = text.replace(COMMAND_TAG, (_match, tag: string, value: string) => {
    tags.set(tag, value)
    return ''
  })
  const name = tags.get('command-name')?.trim()
  if (rest.trim() !== '' || !name) return undefined
  const command = name.startsWith('/') ? name : `/${name}`
  const args = tags.get('command-args')?.trim()
  return args ? `${command} ${args}` : command
}

/** What a local command printed, from a row Claude Code saved after the command. */
export function slashCommandOutput(row: SavedRecord): string | undefined {
  const text = soleText(row)
  if (text === undefined) return undefined
  const shell = SHELL_OUTPUT.exec(text)
  if (!shell) return COMMAND_OUTPUT.exec(text)?.[2]
  const printed = [shell[1]!, shell[2] ?? ''].map((part) => part.trimEnd()).filter(Boolean)
  // As it stood in the terminal; the fence is longer than any inside it.
  const inside = printed.join('\n').match(/`{3,}/g) ?? []
  const fence = '`'.repeat(inside.reduce((most, run) => Math.max(most, run.length + 1), 3))
  return printed.length ? `${fence}\n${printed.join('\n')}\n${fence}` : ''
}

// The Claude desktop app opens a prompt with what it tells the model about the session
// (the scratch folder it made for it, for one), as system-reminder elements in a text
// block of their own or ahead of the prompt's text. Claude never shows them. Captured
// from claude-desktop rows of claude 2.1.295 to 2.1.308. The editor extensions say the same
// way which file is open and what is selected in it.
const LEADING_REMINDERS =
  /^\s*(?:<(system-reminder|ide_opened_file|ide_selection|ide_diagnostics)>[\s\S]*?<\/\1>\s*)+/

// T3 Code ends a prompt that had pictures or files with what it tells the model about them, and
// marks in the text where each was. Captured from its rows of claude 2.1.3xx:
//   sure [Image: image.png; ref=image_1]
//
//   <t3_context version="1">
//   <context kind="image" id="image_1"> … </context>
//   </t3_context>
//
//   [Attached image "image.png" is saved at: /path/of/the.png]
const T3_CONTEXT =
  /\s*<t3_context version="\d+">([\s\S]*?)<\/t3_context>\s*((?:\[Attached (?:image|file) "[^"\n]*" is saved at: [^\n]*\]\s*)*)$/
const T3_REFERENCE = /[^\S\n]?\[[^\]\n]*; ref=([^\]\s]+)\]/g
const T3_FILE = /^\[Attached file "[^"\n]*" is saved at: ([^\n]*)\]\s*$/gm

/** A prompt as it was typed in T3 Code, and the files it had. Its pictures are saved with the row. */
export function withoutT3Context(text: string): SavedPromptParts {
  // Every prompt of a history comes through here, and in one without the block the pattern walks
  // each run of blanks again from every blank in it: 14 s for a pasted 100 KB of them.
  const context = text.includes('<t3_context ') ? T3_CONTEXT.exec(text) : null
  if (!context) return { text, files: [] }
  const named = new Set(
    [...context[1]!.matchAll(/<context [^>]*\bid="([^"]+)"/g)].map((m) => m[1]!),
  )
  return {
    text: text
      .slice(0, context.index)
      .replace(T3_REFERENCE, (mark, id: string) => (named.has(id) ? '' : mark))
      .trim(),
    files: [...context[2]!.matchAll(T3_FILE)].map((m) => m[1]!),
  }
}

/**
 * A prompt's text blocks joined as the user wrote them: reminders a client put in front
 * of a block are left out, and so is a block that held nothing else. A prompt of only
 * reminders keeps them, so it does not turn into an empty message.
 */
export function promptText(parts: readonly string[], separator = '\n'): string {
  const written = parts
    .map((part) => part.replace(LEADING_REMINDERS, ''))
    .filter((part, index) => part !== '' || parts[index] === '')
  return (written.join('').trim() ? written : parts).join(separator)
}

export function isPrompt(row: SavedRecord): boolean {
  return (
    row.type === 'user' &&
    !row.isMeta &&
    !row.isCompactSummary &&
    contentBlocks(row).some((block) => block.type !== 'tool_result') &&
    !isInterruptMarker(row) &&
    slashCommandOutput(row) === undefined
  )
}

function attachment(block: SavedRecord): string | undefined {
  const source = object(block.source)
  const filePath = string(block.file_path) ?? string(block.path) ?? string(source.path)
  if (filePath) return filePath
  if (source.type === 'url') return string(source.url)
  if (source.type === 'base64' && typeof source.data === 'string') {
    const mediaType = string(source.media_type) ?? 'application/octet-stream'
    return `data:${mediaType};base64,${source.data}`
  }
  return undefined
}

/**
 * What was sent with a prompt: a picture or a file by where it is, a pasted picture as itself,
 * and anything else (a document pasted as text, an uploaded file, a pasted PDF) by its name.
 * Its content was for the model: as part of the prompt it read as pages of JSON.
 */
function sentWith(block: SavedRecord): string | undefined {
  const type = string(block.type)
  if (!type || type === 'text' || type === 'tool_result') return undefined
  const ref = attachment(block)
  if (ref && (!ref.startsWith('data:') || ref.startsWith('data:image/'))) return ref
  const name = string(block.title)?.trim() || string(block.name)?.trim()
  if (name) return name
  const kind = type.replace(/_/g, ' ')
  return kind.charAt(0).toUpperCase() + kind.slice(1)
}

function blockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content, null, 2)
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      const block = object(part)
      return string(block.text) ?? (attachment(block) ? '' : JSON.stringify(block, null, 2))
    })
    .join('\n')
}

function toolItem(block: SavedRecord, base: Item): Item {
  return { ...base, ...toolUseItemFields(string(block.name) ?? 'tool', object(block.input)) }
}

function splitCommandAttachedFilePaths(command: string): SavedPromptParts {
  const direct = splitAttachedFilePaths(command)
  if (direct.files.length > 0) return direct
  // A slash command sent with no arguments and attached files loses the blank line before the
  // heading when Claude trims <command-args>; restore it before splitting.
  const bare = /^(\/\S+)\s+(Attached file paths:\n[\s\S]*)$/.exec(command)
  if (!bare) return direct
  const split = splitAttachedFilePaths(`${bare[1]!}\n\n${bare[2]!}`)
  return split.files.length > 0 ? split : direct
}

/** Keep each tool's result on its own typed item, including failed command output. */
export function historyItems(
  row: SavedRecord,
  turnId: string,
  at: number,
  tools: Map<string, Item>,
): Item[] {
  const blocks = contentBlocks(row)
  const rowId = String(row.uuid)
  const base = { turnId, status: 'completed' as const, createdAt: at }
  const rowItems: Item[] = []
  if (row.type === 'user' && isPrompt(row)) {
    const command = slashCommandPrompt(row)
    // A file that is no image went as a path at the end of the text; it is an attachment
    // again here, so the prompt reads as it was written.
    const written =
      command === undefined
        ? splitAttachedFilePaths(promptText(blocks.flatMap((block) => string(block.text) ?? [])))
        : splitCommandAttachedFilePaths(command)
    const { text, files } = withoutT3Context(written.text)
    const attachments = [
      ...blocks.flatMap((block) => sentWith(block) ?? []),
      ...written.files,
      ...files,
    ]
    rowItems.push({
      ...base,
      id: rowId,
      type: 'message',
      role: 'user',
      text,
      ...(attachments.length ? { attachments } : {}),
    })
  }
  // The SDK shows a local command's output as assistant-style text, never as a prompt.
  const output = slashCommandOutput(row)?.trim()
  if (output) {
    rowItems.push({ ...base, id: rowId, type: 'message', role: 'assistant', text: output })
  }
  return [
    ...rowItems,
    ...blocks.flatMap((block, index): Item[] => {
      if (row.type === 'user' && block.type !== 'tool_result') return []
      const itemBase: Item = { ...base, id: `${rowId}:${index}`, type: 'unknown' }
      if (block.type === 'text') {
        return [
          {
            ...itemBase,
            type: row.isApiErrorMessage ? 'error' : 'message',
            role: 'assistant',
            text: row.isApiErrorMessage
              ? readableApiError(string(block.text) ?? '')
              : (string(block.text) ?? ''),
          },
        ]
      }
      if (block.type === 'thinking' || block.type === 'redacted_thinking') {
        // Claude Code saves most thinking without its words: there is nothing to read then.
        return [{ ...itemBase, type: 'reasoning', text: string(block.thinking) ?? '' }]
      }
      if (block.type === 'tool_use' || block.type === 'server_tool_use') {
        const item = toolItem(block, { ...itemBase, status: 'started' })
        const toolId = string(block.id)
        if (toolId) tools.set(toolId, item)
        return [item]
      }
      if (block.type === 'tool_result' || String(block.type).endsWith('_tool_result')) {
        const call = tools.get(string(block.tool_use_id) ?? '')
        const result = object(row.toolUseResult)
        const text = blockText(block.content)
        const exitCode =
          typeof result.exitCode === 'number'
            ? result.exitCode
            : typeof result.code === 'number'
              ? result.code
              : call?.type === 'command' && block.is_error
                ? exitCodeIn(text)
                : undefined
        // Words meant only for the model (an answered question, a skill launching) stay out,
        // as they do live.
        const shownText = shownResult(call, text, block.is_error === true)
        // The transcript never shows a tool's attachments, and the live item carries
        // none. An inline image here was only stored and sent on every open: a
        // screenshot is about 0.7 MB. File and URL references stay.
        const attachments = Array.isArray(block.content)
          ? block.content.flatMap((part) => {
              const ref = attachment(object(part))
              return ref && !ref.startsWith('data:') ? [ref] : []
            })
          : []
        // A finished edit keeps its diff alone, as the live item does: the diff view
        // would show Claude's success message as lines of the file.
        const edited = call?.type === 'file_change' && !block.is_error
        // A plan keeps what its call carried, as the live item does: the result only says
        // whether plan mode ended, which a plan turn refuses on purpose.
        const planned = call?.type === 'plan'
        const item: Item = {
          ...itemBase,
          ...call,
          type: call?.type ?? 'tool_call',
          status: block.is_error && !planned ? 'failed' : 'completed',
          ...(edited || planned
            ? {}
            : {
                text:
                  call?.text && shownText
                    ? `${call.text}\n\n${shownText}`
                    : call?.text || shownText,
              }),
          ...(attachments.length ? { attachments } : {}),
          ...(call?.command ? { command: call.command } : {}),
          ...(call?.path ? { path: call.path } : {}),
          ...(exitCode !== undefined ? { exitCode } : {}),
          ...(typeof result.durationMs === 'number' ? { durationMs: result.durationMs } : {}),
        }
        // A Write over a file that was there reads as a change, as it does live.
        const shown = edited
          ? writtenOver(item, text, row.toolUseResult)
          : movedToBackground(item, row.toolUseResult)
        if (call) tools.set(string(block.tool_use_id) ?? '', shown)
        return [shown]
      }
      const ref = attachment(block)
      return [
        {
          ...itemBase,
          ...(ref
            ? { type: 'message', role: 'assistant', attachments: [ref] }
            : { text: JSON.stringify(block, null, 2) }),
        },
      ]
    }),
  ]
}

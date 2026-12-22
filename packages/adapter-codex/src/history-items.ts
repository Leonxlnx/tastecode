import path from 'node:path'
import type { Item } from '@harness/contracts'
import { binaryPlaceholder, jsonWithoutBinary } from './binary-content.js'
import { object } from './history-values.js'
import { countDiffLines } from './map-item.js'
import { wholeFileHunk } from './whole-file-hunk.js'

type Value = Record<string, unknown>
type Base = Pick<Item, 'id' | 'turnId' | 'createdAt' | 'status'>
/** A multi-part reasoning item's `parts`, which Codex also writes as one event each. */
export type HistoryItem = { item: Item; diff?: string; parts?: string[] }

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value))
    return value
      .map((part) =>
        typeof part === 'string' ? part : text(object(part).text ?? object(part).content),
      )
      .join('')
  return ''
}

function printable(value: unknown): string {
  const readable = text(value)
  if (readable || value === undefined || value === null) return readable
  const placeholders = Array.isArray(value) ? value.map(binaryPlaceholder) : []
  if (placeholders.length && placeholders.every(Boolean)) return placeholders.join('\n')
  return jsonWithoutBinary(value, 2)
}

function attachments(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  return content.flatMap((raw) => {
    const part = object(raw)
    const type = String(part.type).toLowerCase().replaceAll('_', '')
    if (!type.includes('image') && !type.includes('audio')) return []
    const url = part.path ?? part.image_url ?? part.url ?? part.file_path
    if (typeof url === 'string') return [url]
    const nested = object(url).url
    if (typeof nested === 'string') return [nested]
    if (typeof part.data === 'string' && typeof part.mimeType === 'string')
      return [`data:${part.mimeType};base64,${part.data}`]
    return []
  })
}

/**
 * The transcript shows a tool call's text, never its attachments. Inline tool
 * images only added payload: one imported task carried 504 MB of screenshots
 * on every open. File and URL references stay.
 */
function toolAttachments(content: unknown): string[] {
  return attachments(content).filter((reference) => !reference.startsWith('data:'))
}

/** What Codex keeps for the model or itself between the steps: nothing the chat shows. */
const CONTEXT = new Set([
  // The tools offered to the model and a changed reasoning effort.
  'additional_tools',
  'configuration_update',
  // A Git snapshot taken before each turn, and a shortened conversation, saved encrypted.
  'ghost_snapshot',
  'compaction',
  'compaction_summary',
])
export function isContext(payload: Value): boolean {
  return CONTEXT.has(String(payload.type))
}

function message(payload: Value, base: Base, role: 'user' | 'assistant'): HistoryItem[] {
  const images = attachments(payload.content)
  const phase = payload.phase ?? payload.channel
  return [
    {
      item: {
        ...base,
        type: 'message',
        role,
        text: text(payload.text ?? payload.content),
        ...(images.length ? { attachments: images } : {}),
        ...(phase === 'commentary' || phase === 'final_answer'
          ? { phase }
          : phase === 'final'
            ? { phase: 'final_answer' }
            : {}),
      },
    },
  ]
}

/**
 * A path as a Git header names it: relative to the project when inside it,
 * with `/` separators. Undo applies the patch from the project, and Git reads
 * a Windows `\` as part of the file name.
 */
function gitPath(file: string, root: string): string {
  // A rollout keeps the native paths of the machine that recorded it.
  const native = /^(?:[A-Za-z]:|\\\\)/.test(root || file) ? path.win32 : path.posix
  const relative =
    native.isAbsolute(file) && native.isAbsolute(root) ? native.relative(root, file) : ''
  const inside =
    relative !== '' && !native.isAbsolute(relative) && relative.split(native.sep)[0] !== '..'
  return (inside ? relative : file).split(native.sep).join('/')
}

function duration(payload: Value): Pick<Item, 'durationMs'> {
  if (typeof payload.durationMs === 'number') return { durationMs: payload.durationMs }
  const value = object(payload.duration)
  return typeof value.secs === 'number'
    ? { durationMs: value.secs * 1000 + Number(value.nanos ?? 0) / 1e6 }
    : {}
}

/** `root` is the session's project, which file change patches are relative to. */
export function historyItem(payload: Value, original: Base, root = ''): HistoryItem[] {
  const failed =
    /failed|declined|error/i.test(String(payload.status)) ||
    payload.success === false ||
    object(payload.result).isError === true
  const base = { ...original, status: failed ? ('failed' as const) : original.status }
  const type = String(payload.type).replace(/^[a-z]/, (character) => character.toUpperCase())
  switch (type) {
    case 'UserMessage':
      return message(payload, base, 'user')
    case 'AgentMessage':
      return message(payload, base, 'assistant')
    case 'Reasoning': {
      const paragraphs = (value: unknown) =>
        (Array.isArray(value)
          ? value.map((part) => text(typeof part === 'string' ? part : object(part).text))
          : [text(value)]
        ).filter(Boolean)
      const parts = [
        ...paragraphs(payload.summary_text ?? payload.summary),
        ...paragraphs(payload.raw_content ?? payload.content),
      ]
      return parts.length
        ? [
            {
              item: { ...base, type: 'reasoning', text: parts.join('\n\n') },
              ...(parts.length > 1 ? { parts } : {}),
            },
          ]
        : []
    }
    case 'Plan':
      return [{ item: { ...base, type: 'plan', text: text(payload.text ?? payload.content) } }]
    case 'CommandExecution': {
      const command = Array.isArray(payload.command)
        ? payload.command.map(String).join(' ')
        : String(payload.command ?? '')
      return [
        {
          item: {
            ...base,
            type: 'command',
            command,
            text:
              text(payload.aggregated_output ?? payload.aggregatedOutput) ||
              [text(payload.stdout), text(payload.stderr)].filter(Boolean).join('\n'),
            ...(typeof (payload.exit_code ?? payload.exitCode) === 'number'
              ? { exitCode: Number(payload.exit_code ?? payload.exitCode) }
              : {}),
            ...duration(payload),
          },
        },
      ]
    }
    case 'FileChange': {
      const changes: Array<[string, Value]> = Array.isArray(payload.changes)
        ? payload.changes.map((entry) => [String(object(entry).path ?? ''), object(entry)])
        : Object.entries(object(payload.changes)).map(([file, value]) => [file, object(value)])
      return changes.map(([file, change], index) => {
        const kind = String(
          change.type ?? object(change.kind).type ?? change.kind ?? 'update',
        ).toLowerCase()
        let body = text(change.unified_diff ?? change.diff ?? change.content)
        if ((kind === 'add' || kind === 'delete') && typeof change.content === 'string')
          body = wholeFileHunk(kind, change.content)
        const moved = change.move_path ?? object(change.kind).move_path
        const target = typeof moved === 'string' && moved ? moved : file
        const [from, to] = [gitPath(file, root), gitPath(target, root)]
        // Without its mode line Git reads `/dev/null` as a path, and Undo would
        // move a created file to `dev/null` instead of deleting it. Without its
        // rename lines Undo would look for a moved file at its old path.
        const mode =
          kind === 'add'
            ? 'new file mode 100644\n'
            : kind === 'delete'
              ? 'deleted file mode 100644\n'
              : target !== file
                ? `rename from ${from}\nrename to ${to}\n`
                : ''
        const header = `diff --git a/${from} b/${to}\n${mode}`
        // An empty created or deleted file, or a moved one without edits, has
        // no hunk, only its header.
        const diff = body.startsWith('diff --git')
          ? body
          : body
            ? `${header}--- ${kind === 'add' ? '/dev/null' : `a/${from}`}\n+++ ${kind === 'delete' ? '/dev/null' : `b/${to}`}\n${body}`
            : header
        return {
          item: {
            ...base,
            id: `${base.id}:file:${index}`,
            type: 'file_change',
            path: file,
            text: body || `${kind} ${file}`,
            linesAdded: countDiffLines(body, '+'),
            linesRemoved: countDiffLines(body, '-'),
          },
          ...(body || mode ? { diff } : {}),
        }
      })
    }
    case 'McpToolCall':
    case 'DynamicToolCall': {
      const result = object(payload.result)
      const content = result.content ?? payload.content_items ?? payload.contentItems
      const images = toolAttachments(content)
      return [
        {
          item: {
            ...base,
            type: 'tool_call',
            ...duration(payload),
            text: [
              payload.server
                ? `${String(payload.server)}.${String(payload.tool)}`
                : String(payload.tool ?? 'Tool'),
              printable(payload.arguments),
              printable(content ?? payload.result ?? payload.error),
            ]
              .filter(Boolean)
              .join('\n\n'),
            ...(images.length ? { attachments: images } : {}),
          },
        },
      ]
    }
    case 'ImageView':
      return [
        {
          item: {
            ...base,
            type: 'tool_call',
            text: `View image\n${String(payload.path ?? '')}`,
            ...(typeof payload.path === 'string' ? { attachments: [payload.path] } : {}),
          },
        },
      ]
    case 'ContextCompaction':
      return [{ item: { ...base, type: 'tool_call', text: 'Context compacted' } }]
    case 'SubAgentActivity':
      return [
        {
          item: {
            ...base,
            type: 'tool_call',
            text: `Subagent ${String(payload.kind ?? 'activity')}\n${String(payload.agent_path ?? '')}`,
          },
        },
      ]
    // Codex 0.166 writes its web search and sleep as extensions named by `kind`;
    // the app-server streams the same work live as `webSearch` and `sleep`.
    case 'Extension':
      if (payload.kind === 'web.search') {
        const query = payload.query ?? object(payload.action).query
        return [
          {
            item: {
              ...base,
              type: 'tool_call',
              text: `Web search\n${typeof query === 'string' ? query : printable(payload.action)}`,
            },
          },
        ]
      }
      if (payload.kind === 'clock.sleep') {
        return [
          {
            item: {
              ...base,
              type: 'tool_call',
              text: 'Sleep',
              ...(typeof payload.durationMs === 'number' ? { durationMs: payload.durationMs } : {}),
            },
          },
        ]
      }
      return [{ item: { ...base, type: 'unknown', text: printable(payload) } }]
    default:
      return [{ item: { ...base, type: 'unknown', text: printable(payload) } }]
  }
}

export function responseItem(payload: Value, base: Base, output?: unknown): HistoryItem[] {
  switch (payload.type) {
    case 'message': {
      if (payload.role !== 'user' && payload.role !== 'assistant') return []
      if (payload.role === 'assistant' && payload.channel === 'analysis') {
        const value = text(payload.content)
        return value ? [{ item: { ...base, type: 'reasoning', text: value } }] : []
      }
      return message(payload, base, payload.role)
    }
    case 'agent_message':
      return [
        { item: { ...base, type: 'tool_call', text: `Agent message\n${text(payload.content)}` } },
      ]
    case 'reasoning':
      return historyItem({ ...payload, type: 'Reasoning' }, base)
    case 'function_call':
    case 'custom_tool_call': {
      const name = String(payload.name ?? 'Tool')
      const input = payload.arguments ?? payload.input
      const args = typeof input === 'string' ? parseObject(input) : object(input)
      const command = args.cmd ?? args.command
      const result = typeof output === 'string' ? parseObject(output) : object(output)
      const isCommand = /(?:^|[._])(?:exec_command|shell_command|shell)$/.test(name)
      const images = toolAttachments(output)
      if (isCommand && (typeof command === 'string' || Array.isArray(command))) {
        return [
          {
            item: {
              ...base,
              type: 'command',
              command: Array.isArray(command) ? command.join(' ') : command,
              text: printable(result.output ?? output),
              ...(typeof result.exit_code === 'number'
                ? {
                    exitCode: result.exit_code,
                    status: result.exit_code === 0 ? 'completed' : 'failed',
                  }
                : {}),
            },
          },
        ]
      }
      return [
        {
          item: {
            ...base,
            type: 'tool_call',
            text: [name, printable(input), printable(output)].filter(Boolean).join('\n\n'),
            ...(images.length ? { attachments: images } : {}),
          },
        },
      ]
    }
    case 'function_call_output':
    case 'custom_tool_call_output':
      return []
    case 'web_search_call':
      return [
        { item: { ...base, type: 'tool_call', text: `Web search\n${printable(payload.action)}` } },
      ]
    case 'image_generation_call':
      return [{ item: { ...base, type: 'tool_call', text: 'Image generated' } }]
    default:
      return [{ item: { ...base, type: 'unknown', text: printable(payload) } }]
  }
}

function parseObject(value: string): Value {
  try {
    return object(JSON.parse(value))
  } catch {
    return {}
  }
}

import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type {
  DomainEvent,
  Item,
  ProviderHistorySession,
  ProviderHistorySource,
  ProviderLiveSession,
} from '@harness/contracts'

/**
 * Pi saves each session as JSON lines in `<agent dir>/sessions/<folder>/<time>_<id>.jsonl`:
 * a `session` header (id, cwd, time), then entries that each name their `parentId`.
 * Read from Pi's session format 3.
 */
type Entry = Record<string, unknown>

/** How long reading a session takes the server for itself: a long one takes seconds. */
const SLICE_MS = 10

/**
 * How long a session may go without writing before its unfinished turn counts as
 * stopped. Pi keeps no record of which sessions run, so a turn is running while it
 * has not ended and Pi keeps writing. Pi writes a reply when it is complete, so a
 * long reply or a tool that runs silently for longer shows as stopped until Pi
 * writes again; a Pi that was killed mid-turn shows as running for this long.
 */
export const PI_QUIET_MS = 3 * 60_000
const TAIL_BYTES = 256 * 1024
const SESSION_FILE = /^.+_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

export type PiHistorySource = ProviderHistorySource & {
  /** `now` is the clock that decides what is recent; tests pass their own. */
  live(now?: number): Promise<ProviderLiveSession[]>
}

export function createPiHistorySource(options: { root?: string } = {}): PiHistorySource {
  const root = path.resolve(
    options.root ?? process.env['PI_CODING_AGENT_DIR'] ?? path.join(homedir(), '.pi', 'agent'),
  )
  const sessions = path.join(root, 'sessions')
  /** Each transcript's listing, kept while its size and time stay the same. */
  const listed = new Map<string, { key: string; session: ProviderHistorySession | null }>()
  const live = new Map<string, { key: string; open: boolean }>()
  let known: ProviderHistorySession[] = []
  return {
    // A chat TasteCode ran through Pi is named after its session: `pi-<id>`.
    resolveSessionId: (threadId) => (threadId.startsWith('pi-') ? threadId.slice(3) : threadId),
    async list(listOptions) {
      const found: ProviderHistorySession[] = []
      const present = new Set<string>()
      for (const folder of await directories(sessions)) {
        const directory = path.join(sessions, folder)
        for (const name of await readdir(directory).catch(() => [] as string[])) {
          if (!SESSION_FILE.test(name)) continue
          const file = path.join(directory, name)
          const info = await stat(file).catch(() => undefined)
          if (!info?.isFile()) continue
          present.add(file)
          const key = `${info.size}:${info.mtimeMs}`
          let entry = listed.get(file)
          if (entry?.key !== key) {
            const stored = listOptions?.cached?.(file, key)
            const session =
              stored !== undefined ? stored : describe(await lines(file), file, key, info.mtimeMs)
            if (stored === undefined) listOptions?.remember?.(file, key, session)
            entry = { key, session }
            listed.set(file, entry)
          } else if (listOptions?.cached?.(file, key) === undefined) {
            listOptions?.remember?.(file, key, entry.session)
          }
          if (entry.session) found.push(entry.session)
        }
      }
      for (const file of listed.keys()) if (!present.has(file)) listed.delete(file)
      known = found
      return [...found].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    },
    async read(session) {
      const file = session.locator
      if (!file || !inside(sessions, file) || !SESSION_FILE.test(path.basename(file))) return []
      const entries = await lines(file).catch(() => [] as Entry[])
      return piHistoryEvents(session, activeBranch(entries))
    },
    async live(now: number = Date.now()) {
      const running: ProviderLiveSession[] = []
      const seen = new Set<string>()
      await Promise.all(
        known.map(async (session) => {
          // A listing can be two minutes old; a session it saw idle may have started since.
          if (!session.locator || now - session.updatedAt > PI_QUIET_MS + 5 * 60_000) return
          const info = await stat(session.locator).catch(() => undefined)
          if (!info || now - info.mtimeMs > PI_QUIET_MS) return
          seen.add(session.locator)
          const key = `${info.size}:${info.mtimeMs}`
          let entry = live.get(session.locator)
          if (entry?.key !== key) {
            entry = { key, open: lastTurnOpen(await tail(session.locator, info.size)) }
            live.set(session.locator, entry)
          }
          if (entry.open) running.push({ id: session.id, fingerprint: key })
        }),
      )
      for (const file of live.keys()) if (!seen.has(file)) live.delete(file)
      return running
    },
    dispose() {
      listed.clear()
      live.clear()
      known = []
    },
  }
}

/** A session's listing from its lines, or null when nobody wrote in it. */
function describe(
  entries: Entry[],
  file: string,
  revision: string,
  mtimeMs: number,
): ProviderHistorySession | null {
  const header = entries.find((entry) => entry['type'] === 'session')
  const id = text(header?.['id'])
  const cwd = text(header?.['cwd'])
  if (!id || !cwd || !path.isAbsolute(cwd)) return null
  const prompts = entries.flatMap((entry) => {
    const message = record(entry['message'])
    return entry['type'] === 'message' && message['role'] === 'user' ? [prompt(message)] : []
  })
  const first = prompts.find((value) => value)
  if (!first) return null
  const createdAt = date(header?.['timestamp']) ?? mtimeMs
  return {
    id,
    workspacePath: cwd,
    title: title(first),
    createdAt,
    updatedAt: mtimeMs,
    revision,
    locator: file,
  }
}

/**
 * The entries of the branch the session is on: from its last entry back to the
 * start through each `parentId`. A rewound session keeps its abandoned branch in
 * the file too.
 */
export function activeBranch(entries: Entry[]): Entry[] {
  const byId = new Map<string, Entry>()
  for (const entry of entries) {
    const id = text(entry['id'])
    if (id) byId.set(id, entry)
  }
  const branch: Entry[] = []
  let current = [...entries]
    .reverse()
    .find((entry) => text(entry['parentId']) !== undefined || entry['type'] === 'message')
  const visited = new Set<string>()
  while (current) {
    branch.push(current)
    const parent = text(current['parentId'])
    if (!parent || visited.has(parent)) break
    visited.add(parent)
    current = byId.get(parent)
  }
  return branch.reverse()
}

/** Whether the last turn in these lines has not ended: no reply yet, or a reply that ran tools. */
export function lastTurnOpen(entries: Entry[]): boolean {
  for (const entry of [...entries].reverse()) {
    if (entry['type'] !== 'message') continue
    const message = record(entry['message'])
    if (message['role'] === 'user' || message['role'] === 'toolResult') return true
    if (message['role'] === 'assistant') return message['stopReason'] === 'toolUse'
  }
  return false
}

type Turn = { id: string; items: Item[]; tools: Map<string, Item>; status: TurnStatus }
type TurnStatus = 'completed' | 'failed' | 'interrupted'

export function piHistoryEvents(session: ProviderHistorySession, entries: Entry[]): DomainEvent[] {
  const turns: Array<Turn & { createdAt: number }> = []
  for (const entry of entries) {
    if (entry['type'] !== 'message') continue
    const message = record(entry['message'])
    const id = text(entry['id']) ?? String(turns.length)
    const at = number(message['timestamp']) ?? date(entry['timestamp']) ?? session.createdAt
    const role = message['role']
    if (role === 'user') {
      const words = prompt(message)
      if (!words) continue
      turns.push({
        id,
        createdAt: at,
        items: [message_(id, id, 'user', words, at)],
        tools: new Map(),
        status: 'interrupted',
      })
      continue
    }
    const turn = turns.at(-1)
    if (!turn) continue
    if (role === 'assistant') {
      const parts = Array.isArray(message['content']) ? message['content'] : []
      parts.forEach((value, index) => {
        const part = record(value)
        const partId = `${id}-${index}`
        if (part['type'] === 'text' && text(part['text'])) {
          turn.items.push(message_(partId, turn.id, 'assistant', text(part['text'])!, at))
        } else if (part['type'] === 'thinking' && text(part['thinking'])) {
          turn.items.push({
            id: partId,
            turnId: turn.id,
            type: 'reasoning',
            status: 'completed',
            text: text(part['thinking'])!,
            createdAt: at,
          })
        } else if (part['type'] === 'toolCall') {
          const item = toolItem(
            partId,
            turn.id,
            text(part['name']) ?? 'tool',
            record(part['arguments']),
            at,
          )
          turn.items.push(item)
          const call = text(part['id'])
          if (call) turn.tools.set(call, item)
        }
      })
      const stop = message['stopReason']
      const failure = text(message['errorMessage'])
      if (stop === 'error') {
        turn.status = 'failed'
        turn.items.push({
          id: `${id}-error`,
          turnId: turn.id,
          type: 'error',
          status: 'failed',
          text: failure ?? 'Pi stopped with an error.',
          createdAt: at,
        })
      } else if (stop === 'aborted') turn.status = 'interrupted'
      else if (stop === 'toolUse') turn.status = 'interrupted'
      else turn.status = 'completed'
    } else if (role === 'toolResult') {
      const item = turn.tools.get(text(message['toolCallId']) ?? '')
      if (item) {
        const output = contentText(message['content'])
        if (output) item.text = item.type === 'tool_call' ? `${item.text ?? ''}\n${output}` : output
        if (message['isError'] === true) item.status = 'failed'
      }
      // The reply that reads this result is still to come.
      turn.status = 'interrupted'
    }
  }
  if (!turns.length) return []
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: {
        id: session.id,
        provider: 'pi',
        workspacePath: session.workspacePath,
        title: session.title,
        createdAt: session.createdAt,
      },
    },
  ]
  for (const turn of turns) {
    events.push({
      type: 'turn.started',
      turn: { id: turn.id, threadId: session.id, status: 'running', createdAt: turn.createdAt },
    })
    for (const item of turn.items) events.push({ type: 'item.completed', item })
    events.push({ type: 'turn.completed', turnId: turn.id, status: turn.status })
  }
  return events
}

function toolItem(id: string, turnId: string, name: string, args: Entry, createdAt: number): Item {
  const command = text(args['command'])
  const file = text(args['path'])
  if (name === 'bash') {
    return { id, turnId, type: 'command', status: 'completed', command: command ?? name, createdAt }
  }
  if ((name === 'write' || name === 'edit') && file) {
    return { id, turnId, type: 'file_change', status: 'completed', path: file, createdAt }
  }
  return {
    id,
    turnId,
    type: 'tool_call',
    status: 'completed',
    text: `${name}\n${JSON.stringify(args)}`,
    createdAt,
  }
}

function message_(
  id: string,
  turnId: string,
  role: 'user' | 'assistant',
  value: string,
  createdAt: number,
): Item {
  return { id, turnId, type: 'message', role, status: 'completed', text: value, createdAt }
}

/** A prompt's words, without the instructions an extension put before them. */
function prompt(message: Entry): string {
  return contentText(message['content'])
    .replace(/^<system-instructions>[\s\S]*?<\/system-instructions>\s*/, '')
    .trim()
}

function title(words: string): string {
  const line = words.split('\n').find((value) => value.trim()) ?? words
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line.trim()
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .flatMap((part) => {
      const entry = record(part)
      return entry['type'] === 'text' && text(entry['text']) ? [text(entry['text'])!] : []
    })
    .join('\n')
}

async function lines(file: string): Promise<Entry[]> {
  const entries: Entry[] = []
  let until = performance.now() + SLICE_MS
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    entries.push(...parseLines([line]))
    if (performance.now() < until) continue
    await nextTurn()
    until = performance.now() + SLICE_MS
  }
  return entries
}

function parseLines(values: string[]): Entry[] {
  return values.flatMap((line) => {
    if (!line.trim()) return []
    try {
      const value: unknown = JSON.parse(line)
      return typeof value === 'object' && value !== null ? [value as Entry] : []
    } catch {
      return []
    }
  })
}

/** The complete lines in the last part of a file. */
async function tail(file: string, size: number): Promise<Entry[]> {
  const start = Math.max(0, size - TAIL_BYTES)
  const handle = await open(file, 'r').catch(() => undefined)
  if (!handle) return []
  try {
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    const values = buffer.subarray(0, bytesRead).toString('utf8').split('\n')
    if (start > 0) values.shift()
    return parseLines(values)
  } finally {
    await handle.close()
  }
}

async function directories(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

function inside(folder: string, file: string): boolean {
  const relative = path.relative(folder, file)
  return (
    !relative.startsWith('..') &&
    !path.isAbsolute(relative) &&
    relative.split(path.sep).length === 2
  )
}

function record(value: unknown): Entry {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Entry)
    : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function date(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

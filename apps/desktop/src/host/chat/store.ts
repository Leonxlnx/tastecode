/**
 * The chats Yolren keeps between runs, in its own folder and readable only by you: one
 * small list of them (`chats/index.json`), and each chat's items and details in a file of
 * its own (`chats/<id>.json`), read when the chat is first opened.
 *
 * A chat's file name is always worked out from its id, which has a fixed shape, so nothing
 * a window sends can name another file. Also here: the two files Claude Code is pointed at
 * when a chat starts (Yolren's tool server and its instructions), carrying a conversation
 * from one account's folder to another's when you put work on another account, and the
 * folder a chat with no folder works in (`work/<id>`).
 *
 * Kept with a chat, for the host only: the conversation its agent is to start from next
 * (`from`: a fork that hasn't been spoken to yet, or a chat that went back to an earlier
 * message), and for a fork of a chat with no folder, whose folder it works in (`home`).
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ChatInfo, ChatItem, ChatSetup, ChatSummary } from '@yolren/contracts'
import { home, replaceFile, runDir } from '../agents/store'
import { INSTRUCTIONS, SERVER } from './tools'

const dir = () => join(home(), 'chats')
const indexFile = () => join(dir(), 'index.json')

const ID = /^[a-z0-9][a-z0-9-]{7,47}$/
export const validId = (id: unknown): id is string => typeof id === 'string' && ID.test(id)
const chatFile = (id: string) => join(dir(), `${id}.json`)

/** Claude Code's ids for its conversations: a UUID. */
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const validSession = (id: unknown): id is string =>
  typeof id === 'string' && SESSION.test(id)

/** Where a chat's agent starts from next: a copy of another conversation of the agent's
    (Claude Code's id for it), only up to `at` (its id for a message in it) when given. */
export type Origin = { session: string; at?: string }
/** What's kept with a chat beside its items and details. */
export type Kept = { from?: Origin | undefined; home?: string | undefined }

function write(file: string, value: unknown) {
  try {
    mkdirSync(dir(), { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 })
    replaceFile(temporary, file)
  } catch {
    // Kept in memory; the next change writes again.
  }
}

function read(file: string): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const CHAT_MODES = new Set(['ask', 'auto', 'review', 'full'])

/** A setup as a window or a file gave it, made whole: anything missing or odd falls back. */
export function setupOf(value: unknown, fallback?: ChatSetup): ChatSetup {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const model = typeof raw['model'] === 'string' && /^[\w.[\]-]{1,64}$/.test(raw['model'])
  return {
    agent: 'claude',
    model: model ? (raw['model'] as string) : (fallback?.model ?? 'opus'),
    effort: EFFORTS.has(raw['effort'] as string)
      ? (raw['effort'] as ChatSetup['effort'])
      : (fallback?.effort ?? 'high'),
    mode: CHAT_MODES.has(raw['mode'] as string)
      ? (raw['mode'] as ChatSetup['mode'])
      : (fallback?.mode ?? 'ask'),
    // Only ever kept when it's off: on is the default.
    ...((typeof raw['questions'] === 'boolean' ? raw['questions'] : fallback?.questions) === false
      ? { questions: false }
      : {}),
  }
}

export const blankInfo = (setup: ChatSetup): ChatInfo => ({
  setup,
  tasks: [],
  files: [],
  turns: 0,
  worked: 0,
  tokens: { in: 0, out: 0, cached: 0 },
  cost: 0,
})

/** The chats, as last kept. Nothing is running after a restart, whatever the file says. */
export function loadList(): ChatSummary[] {
  const list = read(indexFile())?.['chats']
  if (!Array.isArray(list)) return []
  return list.flatMap((each: unknown): ChatSummary[] => {
    const raw = (each ?? {}) as Record<string, unknown>
    if (!validId(raw['id']) || typeof raw['cwd'] !== 'string') return []
    const state = raw['state'] === 'failed' ? 'failed' : 'idle'
    return [
      {
        id: raw['id'],
        title: typeof raw['title'] === 'string' ? raw['title'].slice(0, 200) : 'New chat',
        cwd: raw['cwd'],
        ...(typeof raw['branch'] === 'string' ? { branch: raw['branch'] } : {}),
        agent: 'claude',
        created: Number(raw['created']) || Date.now(),
        updated: Number(raw['updated']) || Date.now(),
        state,
        unread: raw['unread'] === true,
        ...(raw['kind'] === 'side' || raw['kind'] === 'inline' ? { kind: raw['kind'] } : {}),
      },
    ]
  })
}

export const saveList = (chats: ChatSummary[]) => write(indexFile(), { v: 1, chats })

/** Where Claude Code is asked for a chat with no folder's commands: Yolren's work folder. */
export function workRoot(): string {
  const path = join(home(), 'work')
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 })
  } catch {
    // Asked anyway; it says it can't.
  }
  return path
}

/**
 * A chat's items and details. What was under way when it was last kept is over: text is
 * no longer being written, a tool that never finished didn't, an open question was left.
 */
export function loadChat(
  id: string,
  setup: ChatSetup,
): { items: ChatItem[]; info: ChatInfo } & Kept {
  const raw = validId(id) ? read(chatFile(id)) : null
  const origin = (raw?.['from'] ?? {}) as Record<string, unknown>
  const from: Origin | undefined = validSession(origin['session'])
    ? { session: origin['session'], ...(validSession(origin['at']) ? { at: origin['at'] } : {}) }
    : undefined
  const home = validId(raw?.['home']) ? raw['home'] : undefined
  const kept = (raw?.['info'] ?? {}) as Partial<ChatInfo>
  const info: ChatInfo = { ...blankInfo(setupOf(kept.setup, setup)), ...kept }
  info.setup = setupOf(kept.setup, setup)
  if (!validSession(info.session)) delete info.session
  delete info.doing
  delete info.since
  const list = Array.isArray(raw?.['items']) ? (raw['items'] as ChatItem[]) : []
  const items = list.flatMap((item): ChatItem[] => {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') return []
    if (item.kind === 'text' || item.kind === 'thinking') return [{ ...item, live: false }]
    if (item.kind === 'tool' && (item.state === 'running' || item.state === 'asking'))
      return [{ ...item, state: 'failed' }]
    if (item.kind === 'question' && item.state === 'open') return [{ ...item, state: 'skipped' }]
    if (item.kind === 'user' && item.queued) return [{ ...item, queued: false }]
    // A box from before boxes had to be earned (Claude Code's "needs you" after every
    // turn): put away.
    if (item.kind === 'wrap' && item.ask?.startsWith('Needs you: '))
      return [{ ...item, closed: true }]
    return [item]
  })
  return { items, info, ...(from ? { from } : {}), ...(home ? { home } : {}) }
}

export const saveChat = (id: string, items: ChatItem[], info: ChatInfo, kept: Kept = {}) => {
  if (!validId(id)) return
  const from = kept.from && { session: kept.from.session, at: kept.from.at }
  write(chatFile(id), { v: 1, items, info, ...(from ? { from } : {}), home: kept.home })
}

export function deleteChat(id: string) {
  if (!validId(id)) return
  rmSync(chatFile(id), { force: true })
  try {
    // Its own folder goes too if it was one with no folder and nothing was made in it;
    // what an agent made there is yours, and stays.
    rmdirSync(workFolder(id))
  } catch {
    // Not there, or not empty.
  }
}

export const workFolder = (id: string) => join(home(), 'work', id)

/**
 * Where a chat with no folder works: a folder of its own under Yolren's, made as it's
 * asked for. Its name is the chat's id, so it's the same one each time the chat is picked
 * up (the agent finds its conversation by the folder it runs in).
 */
export function workDir(id: string): string {
  const path = workFolder(id)
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 })
  } catch {
    // The agent then fails to start there, and the chat says so.
  }
  return path
}

/**
 * The two files a chat's Claude Code is started with: where Yolren's tool server is (it's
 * served by the host itself, so only its name is in there) and Yolren's instructions.
 * Files, not arguments, so nothing needs quoting on any platform.
 */
export function startFiles(): { serverFile: string; promptFile: string } {
  const run = runDir()
  const serverFile = join(run, 'chat-tools.json')
  const promptFile = join(run, 'chat-instructions.md')
  writeFileSync(
    serverFile,
    JSON.stringify({ mcpServers: { [SERVER]: { type: 'sdk', name: SERVER } } }),
    { mode: 0o600 },
  )
  writeFileSync(promptFile, INSTRUCTIONS, { mode: 0o600 })
  return { serverFile, promptFile }
}

/** Where Claude Code keeps an account's conversations: an added account's own folder, or
    its usual one. */
const claudeDir = (account?: string) =>
  account ?? (process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude'))

const isReal = (path: string, what: 'dir' | 'file') => {
  try {
    const stat = lstatSync(path)
    return what === 'dir' ? stat.isDirectory() : stat.isFile()
  } catch {
    return false
  }
}

/**
 * Takes a conversation along when you put its chat's work on another account (Settings'
 * Agents; never by itself at a limit): Claude Code keeps each
 * as one transcript under the account's `projects`, and can only carry on one it finds in
 * the folder it runs with. Only that transcript is copied (it holds the conversation, never
 * a sign-in), only between real folders (never through a link), and never over a newer
 * copy. Says whether the conversation is there to be carried on.
 */
export function carry(session: string, from?: string, to?: string): boolean {
  if (!validSession(session)) return false
  const source = join(claudeDir(from), 'projects')
  const target = join(claudeDir(to), 'projects')
  if (source === target) return true
  try {
    if (!isReal(source, 'dir')) return false
    for (const project of readdirSync(source)) {
      const file = join(source, project, `${session}.jsonl`)
      if (!isReal(join(source, project), 'dir') || !isReal(file, 'file')) continue
      const folder = join(target, project)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      if (!isReal(target, 'dir') || !isReal(folder, 'dir')) return false
      const copy = join(folder, `${session}.jsonl`)
      if (existsSync(copy) && !isReal(copy, 'file')) return false
      if (!existsSync(copy) || lstatSync(copy).mtimeMs < lstatSync(file).mtimeMs)
        copyFileSync(file, copy)
      return true
    }
  } catch {
    // Not carried: the chat goes on without what came before.
  }
  return false
}

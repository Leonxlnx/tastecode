import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { ProviderHistorySession, ProviderHistorySource } from '@harness/contracts'
import { grokHistorySteps, record, text } from './history-transcript.js'
import { liveGrokSessions, type GrokLiveCache } from './live-sessions.js'

export type GrokHistoryOptions = { root?: string }

/** How long reading a session takes the server for itself: a long one takes seconds. */
const SLICE_MS = 10

/** How the ACP adapter names a Grok chat's thread (adapter-acp: `acp-<agent>-<session>`). */
const ACP_THREAD = 'acp-grok-'

/** Read Grok's local session store without launching the CLI or modifying its files. */
export function createGrokHistorySource(options: GrokHistoryOptions = {}): ProviderHistorySource {
  const root = path.resolve(options.root ?? process.env.GROK_HOME ?? path.join(homedir(), '.grok'))
  const sessionsRoot = path.join(root, 'sessions')
  // Background refreshes list every session again. An unchanged summary file
  // keeps its parsed contents instead of being resolved, read and parsed again.
  const summaries = new Map<string, { revision: string; summary: Record<string, unknown> }>()
  // What the last listing found, for the frequent check of which sessions run.
  let known: ProviderHistorySession[] = []
  const liveCache: GrokLiveCache = new Map()
  return {
    // A chat TasteCode runs over ACP (Grok with MCP servers) is named after its session:
    // `acp-grok-<id>`, with no session reported apart from it. Without this its saved
    // session was imported again as a second chat.
    resolveSessionId: (threadId) =>
      threadId.startsWith(ACP_THREAD) ? threadId.slice(ACP_THREAD.length) : threadId,
    async list() {
      const sessions: ProviderHistorySession[] = []
      const listed = new Set<string>()
      for (const workspace of await directories(sessionsRoot)) {
        const folder = path.join(sessionsRoot, workspace)
        const names = await directories(folder)
        // Bound disk work when a provider has thousands of saved sessions.
        for (let offset = 0; offset < names.length; offset += 16) {
          const batch = await Promise.all(
            names.slice(offset, offset + 16).map(async (id) => {
              const directory = path.join(folder, id)
              const [summaryStat, updatesStat, chatStat] = await Promise.all([
                stat(path.join(directory, 'summary.json')).catch(() => undefined),
                stat(path.join(directory, 'updates.jsonl')).catch(() => undefined),
                stat(path.join(directory, 'chat_history.jsonl')).catch(() => undefined),
              ])
              if (!updatesStat && !chatStat) return undefined
              listed.add(directory)
              const summaryRevision = summaryStat
                ? `${summaryStat.size}:${summaryStat.mtimeMs}`
                : '-'
              let cached = summaries.get(directory)
              if (cached?.revision !== summaryRevision) {
                // A locked or broken summary must not hide every other session.
                // Show the last readable one, uncached, so the next refresh retries.
                const summary = summaryStat
                  ? await readSessionFile(directory, 'summary.json').then(
                      (value) => parseRecord(value ?? ''),
                      () => undefined,
                    )
                  : {}
                cached = { revision: summaryRevision, summary: summary ?? cached?.summary ?? {} }
                if (summary) summaries.set(directory, cached)
              }
              const summary = cached.summary
              // Nobody wrote in it: a session opened only to read the project's
              // commands and MCP servers is no chat to list.
              if (summary.num_messages === 0) return undefined
              const info = record(summary.info)
              let decoded = ''
              try {
                decoded = decodeURIComponent(workspace)
              } catch {
                /* Invalid folders stay isolated. */
              }
              const workspacePath = text(info.cwd) ?? decoded
              if (!path.isAbsolute(workspacePath)) return undefined
              const updatedAt = Math.max(
                updatesStat?.mtimeMs ?? 0,
                chatStat?.mtimeMs ?? 0,
                date(summary.updated_at, 0),
                date(summary.last_active_at, 0),
              )
              // Grok writes the summary as the same name it generates; neither is the prompt.
              const name =
                text(summary.generated_title) ??
                text(summary.title) ??
                text(summary.session_summary)
              return {
                id: text(info.id) ?? id,
                workspacePath,
                title: name ?? 'Grok chat',
                ...(name ? { named: true } : {}),
                createdAt: date(
                  summary.created_at,
                  chatStat?.birthtimeMs ?? updatesStat?.birthtimeMs ?? updatedAt,
                ),
                updatedAt,
                revision: [summaryStat, updatesStat, chatStat]
                  .map((s) => (s ? `${s.size}:${s.mtimeMs}` : '-'))
                  .join('|'),
                locator: directory,
                ...(summary.archived === true ? { archived: true } : {}),
              } satisfies ProviderHistorySession
            }),
          )
          for (const session of batch) if (session) sessions.push(session)
        }
      }
      for (const directory of summaries.keys()) {
        if (!listed.has(directory)) summaries.delete(directory)
      }
      known = sessions
      return sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    },
    live() {
      return liveGrokSessions(known, liveCache)
    },
    async read(session) {
      if (!session.locator) return []
      const [base, directory] = await Promise.all([
        realpath(sessionsRoot).catch(() => ''),
        realpath(session.locator).catch(() => ''),
      ])
      const relative = path.relative(base, directory)
      if (
        !base ||
        !directory ||
        relative.startsWith('..') ||
        path.isAbsolute(relative) ||
        relative.split(path.sep).length !== 2
      )
        return []
      const [updates, chat] = await Promise.all([
        readSessionFile(directory, 'updates.jsonl'),
        readSessionFile(directory, 'chat_history.jsonl'),
      ])
      const [, updatesRevision, chatRevision] = session.revision.split('|')
      if (
        (updatesRevision && updatesRevision !== '-' && updates === undefined) ||
        (chatRevision && chatRevision !== '-' && chat === undefined)
      )
        return []
      if (updates === undefined && chat === undefined) return []
      const events = await inSlices(
        grokHistorySteps(
          session,
          await inSlices(jsonLines(updates ?? '')),
          await inSlices(jsonLines(chat ?? '')),
        ),
      )
      return events.some((event) => event.type === 'item.completed') ? events : []
    },
  }
}

async function readSessionFile(directory: string, name: string): Promise<string | undefined> {
  try {
    const [folder, file] = await Promise.all([
      realpath(directory),
      realpath(path.join(directory, name)),
    ])
    if (path.dirname(file) !== folder) return undefined
    if (!(await stat(file)).isFile()) throw new Error(`Grok history is not a file: ${name}`)
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function directories(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

function parseRecord(value: string) {
  try {
    return record(JSON.parse(value))
  } catch {
    return {}
  }
}

type SavedRecord = ReturnType<typeof record>

function* jsonLines(value: string): Generator<void, SavedRecord[]> {
  const records: SavedRecord[] = []
  for (const line of value.split('\n')) {
    const parsed = parseRecord(line)
    if (Object.keys(parsed).length) records.push(parsed)
    yield
  }
  return records
}

/** Runs a long read a step at a time, and lets other work run every few milliseconds. */
async function inSlices<Result>(steps: Iterator<void, Result, void>): Promise<Result> {
  let until = performance.now() + SLICE_MS
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() < until) continue
    await nextTurn()
    until = performance.now() + SLICE_MS
  }
}

function date(value: unknown, fallback: number) {
  const parsed =
    typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN
  return Number.isFinite(parsed) ? parsed : fallback
}

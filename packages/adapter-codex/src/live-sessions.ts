import { open, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderHistorySession, ProviderLiveSession } from '@harness/contracts'
import { isPacked } from './compressed-rollout.js'

/**
 * How long a session may go without writing before its open turn counts as
 * stopped. Codex keeps no record of which sessions run, so a turn is running
 * while its rollout has no end for it and keeps being written. A command that
 * runs silently for longer shows as stopped until Codex writes again; a CLI
 * that was killed mid-turn shows as running for this long.
 */
export const CODEX_QUIET_MS = 3 * 60_000
/** The end of a rollout read to find its last turn's start and end. */
const TAIL_BYTES = 256 * 1024
const ROLLOUT =
  /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

export type CodexLiveCache = Map<string, { key: string; open: boolean }>

/**
 * Sessions with a turn running in Codex right now (its CLI, or the Codex app):
 * rollouts written within the quiet time whose last turn has not ended. Looks at
 * the sessions the last listing knows and at today's and yesterday's folders,
 * where a session that began since then is saved.
 */
export async function liveCodexSessions(
  home: string,
  known: Iterable<ProviderHistorySession>,
  cache: CodexLiveCache,
  now = Date.now(),
): Promise<ProviderLiveSession[]> {
  const candidates = new Map<string, string>()
  for (const session of known) {
    if (session.internal || session.archived || !session.locator) continue
    // Codex packs only what nobody wrote to for a week, and unpacks it before it goes on.
    if (isPacked(session.locator)) continue
    // A listing can be two minutes old; a session it saw idle may have started since.
    if (now - session.updatedAt < CODEX_QUIET_MS + 5 * 60_000)
      candidates.set(session.locator, session.id)
  }
  for (const day of [now, now - 86_400_000]) {
    const date = new Date(day)
    const folder = path.join(
      home,
      'sessions',
      String(date.getFullYear()),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    )
    for (const name of await readdir(folder).catch(() => [] as string[])) {
      const id = ROLLOUT.exec(name)?.[1]
      const file = path.join(folder, name)
      if (id && !candidates.has(file)) candidates.set(file, id)
    }
  }
  const live: ProviderLiveSession[] = []
  const seen = new Set<string>()
  await Promise.all(
    [...candidates].map(async ([file, id]) => {
      const info = await stat(file).catch(() => undefined)
      if (!info || now - info.mtimeMs > CODEX_QUIET_MS) return
      seen.add(file)
      const key = `${info.size}:${info.mtimeMs}`
      let entry = cache.get(file)
      if (entry?.key !== key) {
        entry = { key, open: lastTurnOpen(await tail(file, info.size)) }
        cache.set(file, entry)
      }
      if (entry.open) live.push({ id, fingerprint: key })
    }),
  )
  for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file)
  return live
}

/**
 * Whether the last turn in these rollout lines has started and not ended. A tail
 * with neither (one turn wrote more than the tail holds) is a turn under way.
 */
export function lastTurnOpen(lines: string[]): boolean {
  let open: boolean | undefined
  let activity = false
  for (const line of lines) {
    let record: { type?: unknown; payload?: Record<string, unknown> }
    try {
      record = JSON.parse(line) as typeof record
    } catch {
      continue
    }
    const payload = record.payload ?? {}
    activity = true
    // A turn run inside another (a review, a compaction) does not start or end the outer one.
    const inner =
      typeof payload.root_turn_id === 'string' && payload.root_turn_id !== payload.turn_id
    if (inner) continue
    if (record.type === 'event_msg' && payload.type === 'task_started') open = true
    else if (
      record.type === 'event_msg' &&
      ['task_complete', 'turn_aborted', 'task_failed'].includes(String(payload.type))
    )
      open = false
  }
  return open ?? activity
}

/** The complete lines in the last part of a file. */
async function tail(file: string, size: number): Promise<string[]> {
  const start = Math.max(0, size - TAIL_BYTES)
  const handle = await open(file, 'r').catch(() => undefined)
  if (!handle) return []
  try {
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n')
    // The first line of a tail that starts mid-file is cut; the last may still be written.
    if (start > 0) lines.shift()
    return lines.filter((line) => line.trim())
  } finally {
    await handle.close()
  }
}

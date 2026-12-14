import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderHistorySession, ProviderLiveSession } from '@harness/contracts'

/**
 * How long a session may go without writing before its open turn counts as
 * stopped. Grok keeps no record of which sessions run (its lock files stay
 * behind), so a turn is running while it has not ended and Grok keeps writing.
 */
export const GROK_QUIET_MS = 3 * 60_000
const TAIL_BYTES = 256 * 1024

export type GrokLiveCache = Map<string, { key: string; open: boolean }>

/**
 * Sessions with a turn running in the Grok CLI right now, among those the last
 * listing knows: `updates.jsonl` written within the quiet time, and no
 * `turn_completed` after the turn's last prompt or reply.
 */
export async function liveGrokSessions(
  known: Iterable<ProviderHistorySession>,
  cache: GrokLiveCache,
  now = Date.now(),
): Promise<ProviderLiveSession[]> {
  const live: ProviderLiveSession[] = []
  const seen = new Set<string>()
  await Promise.all(
    [...known].map(async (session) => {
      if (session.internal || session.archived || !session.locator) return
      // A listing can be two minutes old; a session it saw idle may have started since.
      if (now - session.updatedAt > GROK_QUIET_MS + 5 * 60_000) return
      const file = path.join(session.locator, 'updates.jsonl')
      const info = await stat(file).catch(() => undefined)
      if (!info || now - info.mtimeMs > GROK_QUIET_MS) return
      seen.add(file)
      const key = `${info.size}:${info.mtimeMs}`
      let entry = cache.get(file)
      if (entry?.key !== key) {
        entry = { key, open: lastTurnOpen(await tail(file, info.size)) }
        cache.set(file, entry)
      }
      if (entry.open) live.push({ id: session.id, fingerprint: key })
    }),
  )
  for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file)
  return live
}

/** Whether anything of a turn was written after the last `turn_completed`. */
export function lastTurnOpen(lines: string[]): boolean {
  let open = false
  for (const line of lines) {
    let row: { params?: { update?: { sessionUpdate?: unknown } } }
    try {
      row = JSON.parse(line) as typeof row
    } catch {
      continue
    }
    const type = row.params?.update?.sessionUpdate
    if (type === 'turn_completed') open = false
    else if (
      type === 'user_message_chunk' ||
      type === 'agent_message_chunk' ||
      type === 'agent_thought_chunk' ||
      type === 'tool_call' ||
      type === 'tool_call_update' ||
      type === 'plan'
    )
      open = true
  }
  return open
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
    if (start > 0) lines.shift()
    return lines.filter((line) => line.trim())
  } finally {
    await handle.close()
  }
}

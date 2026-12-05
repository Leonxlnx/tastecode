import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderLiveSession } from '@harness/contracts'

/**
 * How long a busy session may go without writing before its turn counts as stopped.
 * A CLI killed mid-turn leaves its file saying "busy", and the system later gives
 * its process id to another process, so a running process alone does not prove the
 * turn still runs. Claude Code marks the session busy itself, so this is the window
 * used for a session its provider marks busy (OpenCode's): a long silent Bash call
 * or sub-agent still counts as running, and a killed CLI's record whose process id
 * was reused counts as stopped after this long.
 */
export const CLAUDE_QUIET_MS = 30 * 60_000

/**
 * Sessions with a turn running in a Claude Code CLI right now. Each running CLI
 * keeps a small file, `<config>/sessions/<pid>.json`, with its session id and
 * `status`: "busy" while a turn runs, "idle" while it waits for the user. A CLI
 * that crashed leaves its file behind, so its process must still be alive and the
 * session (its transcript, or one of its sub-agents') must have been written within
 * the quiet time.
 *
 * `transcripts` names where a session's saved transcript may be, likeliest first;
 * the fingerprint is that file's size and time, so the server reads it again as it grows.
 * `now` is the clock that decides what is recent; tests pass their own.
 */
export async function liveClaudeSessions(
  configDir: string,
  transcripts: (id: string, cwd: string | undefined) => string[],
  now: number = Date.now(),
): Promise<ProviderLiveSession[]> {
  const folder = path.join(configDir, 'sessions')
  const names = await readdir(folder).catch(() => [] as string[])
  const live = new Map<string, ProviderLiveSession>()
  await Promise.all(
    names
      .filter((name) => /^\d+\.json$/.test(name))
      .map(async (name) => {
        const recordFile = path.join(folder, name)
        const [record, written] = await Promise.all([
          readFile(recordFile, 'utf8').then(
            (text) => JSON.parse(text) as unknown,
            () => undefined,
          ),
          stat(recordFile).catch(() => undefined),
        ])
        if (typeof record !== 'object' || record === null) return
        const { sessionId, pid, status, cwd, updatedAt } = record as Record<string, unknown>
        if (typeof sessionId !== 'string' || typeof pid !== 'number' || status !== 'busy') return
        if (!processAlive(pid)) return
        let info: Awaited<ReturnType<typeof stat>> | undefined
        let transcript: string | undefined
        for (const file of transcripts(sessionId, typeof cwd === 'string' ? cwd : undefined)) {
          info = await stat(file).catch(() => undefined)
          if (info) {
            transcript = file
            break
          }
        }
        const recorded =
          typeof updatedAt === 'number'
            ? updatedAt
            : typeof updatedAt === 'string'
              ? Date.parse(updatedAt)
              : Number.NaN
        let last = Math.max(
          written?.mtimeMs ?? 0,
          Number(info?.mtimeMs ?? 0),
          Number.isFinite(recorded) ? recorded : 0,
        )
        // A sub-agent writes its own transcript, not the session's.
        if (now - last > CLAUDE_QUIET_MS && transcript)
          last = Math.max(last, await lastSubagentWrite(transcript, sessionId))
        if (now - last > CLAUDE_QUIET_MS) return
        live.set(sessionId, {
          id: sessionId,
          fingerprint: info ? `${info.size}:${info.mtimeMs}` : `status:${String(updatedAt)}`,
        })
      }),
  )
  return [...live.values()]
}

/** When a sub-agent of the session last wrote: `<session>/subagents/*.jsonl` beside its transcript. */
async function lastSubagentWrite(transcript: string, sessionId: string): Promise<number> {
  const folder = path.join(path.dirname(transcript), sessionId, 'subagents')
  const names = await readdir(folder).catch(() => [] as string[])
  const times = await Promise.all(
    names
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) =>
        stat(path.join(folder, name)).then(
          (info) => info.mtimeMs,
          () => 0,
        ),
      ),
  )
  return times.reduce((newest, time) => Math.max(newest, time), 0)
}

/** Claude Code names a project's transcript folder after its path, every other character a dash. */
export function claudeProjectFolder(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/** Whether a process with this id runs; one owned by another user counts. */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

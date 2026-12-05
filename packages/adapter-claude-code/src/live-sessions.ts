import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderLiveSession } from '@harness/contracts'

/**
 * Sessions with a turn running in a Claude Code CLI right now. Each running CLI
 * keeps a small file, `<config>/sessions/<pid>.json`, with its session id and
 * `status`: "busy" while a turn runs, "idle" while it waits for the user. A CLI
 * that crashed leaves its file behind, so its process must still be alive.
 *
 * `transcripts` names where a session's saved transcript may be, likeliest first;
 * the fingerprint is that file's size and time, so the server reads it again as it grows.
 */
export async function liveClaudeSessions(
  configDir: string,
  transcripts: (id: string, cwd: string | undefined) => string[],
): Promise<ProviderLiveSession[]> {
  const folder = path.join(configDir, 'sessions')
  const names = await readdir(folder).catch(() => [] as string[])
  const live = new Map<string, ProviderLiveSession>()
  await Promise.all(
    names
      .filter((name) => /^\d+\.json$/.test(name))
      .map(async (name) => {
        const record = await readFile(path.join(folder, name), 'utf8').then(
          (text) => JSON.parse(text) as unknown,
          () => undefined,
        )
        if (typeof record !== 'object' || record === null) return
        const { sessionId, pid, status, cwd, updatedAt } = record as Record<string, unknown>
        if (typeof sessionId !== 'string' || typeof pid !== 'number' || status !== 'busy') return
        if (!processAlive(pid)) return
        let info: Awaited<ReturnType<typeof stat>> | undefined
        for (const file of transcripts(sessionId, typeof cwd === 'string' ? cwd : undefined)) {
          info = await stat(file).catch(() => undefined)
          if (info) break
        }
        live.set(sessionId, {
          id: sessionId,
          fingerprint: info ? `${info.size}:${info.mtimeMs}` : `status:${String(updatedAt)}`,
        })
      }),
  )
  return [...live.values()]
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

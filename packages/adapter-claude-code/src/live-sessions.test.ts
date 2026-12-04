import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeProjectFolder, liveClaudeSessions, processAlive } from './live-sessions.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Each record in a file of its own; a CLI names its file after its process. */
function config(records: Array<Record<string, unknown>>) {
  const root = mkdtempSync(path.join(tmpdir(), 'claude-live-'))
  roots.push(root)
  mkdirSync(path.join(root, 'sessions'))
  records.forEach((record, index) =>
    writeFileSync(path.join(root, 'sessions', `${index + 100}.json`), JSON.stringify(record)),
  )
  return root
}

describe('Claude Code sessions running in a terminal', () => {
  it('are the busy ones whose CLI still runs', async () => {
    const dead = 2 ** 22 + 12345
    expect(processAlive(dead)).toBe(false)
    const root = config([
      { pid: process.pid, sessionId: 'busy', status: 'busy', cwd: '/work/site' },
      { pid: process.pid, sessionId: 'waiting', status: 'idle' },
      { pid: dead, sessionId: 'crashed', status: 'busy' },
    ])
    // Not a session record: the CLI's key file beside it.
    writeFileSync(path.join(root, 'sessions', '100.abc.key'), 'key')
    const live = await liveClaudeSessions(root, () => [])
    expect(live.map((session) => session.id)).toEqual(['busy'])
  })

  it('fingerprint the transcript, so it is read again as it grows', async () => {
    const root = config([
      { pid: process.pid, sessionId: 'busy', status: 'busy', cwd: '/work/site' },
    ])
    const folder = path.join(root, 'projects', claudeProjectFolder('/work/site'))
    mkdirSync(folder, { recursive: true })
    const file = path.join(folder, 'busy.jsonl')
    writeFileSync(file, '{}\n')
    const transcripts = (id: string, cwd: string | undefined) =>
      cwd ? [path.join(root, 'projects', claudeProjectFolder(cwd), `${id}.jsonl`)] : []
    const [first] = await liveClaudeSessions(root, transcripts)
    writeFileSync(file, '{}\n{}\n')
    const [second] = await liveClaudeSessions(root, transcripts)
    expect(first?.fingerprint).toMatch(/^3:/)
    expect(second?.fingerprint).toMatch(/^6:/)
  })

  it('name a project folder the way Claude Code does', () => {
    expect(claudeProjectFolder('/Users/me/Developer/harness')).toBe('-Users-me-Developer-harness')
    expect(claudeProjectFolder('C:\\work\\my site')).toBe('C--work-my-site')
  })

  it('are none without a sessions folder', async () => {
    expect(
      await liveClaudeSessions(path.join(tmpdir(), 'no-such-claude-config'), () => []),
    ).toEqual([])
  })
})

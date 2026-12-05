import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_QUIET_MS,
  claudeProjectFolder,
  liveClaudeSessions,
  processAlive,
} from './live-sessions.js'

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

  it('leave out a busy session not written within the quiet time, whose process id may be reused', async () => {
    const hourAgo = Date.now() - 60 * 60_000
    // A CLI killed mid-turn an hour ago; this test's own process now has its id.
    const root = config([
      {
        pid: process.pid,
        sessionId: 'killed',
        status: 'busy',
        cwd: '/work/site',
        updatedAt: hourAgo,
      },
    ])
    const folder = path.join(root, 'projects', claudeProjectFolder('/work/site'))
    mkdirSync(folder, { recursive: true })
    const file = path.join(folder, 'killed.jsonl')
    writeFileSync(file, '{}\n')
    for (const written of [file, path.join(root, 'sessions', '100.json')])
      utimesSync(written, hourAgo / 1000, hourAgo / 1000)
    const transcripts = (id: string, cwd: string | undefined) =>
      cwd ? [path.join(root, 'projects', claudeProjectFolder(cwd), `${id}.jsonl`)] : []
    expect(await liveClaudeSessions(root, transcripts)).toEqual([])

    // Still running, silent for a while: its transcript was written within the quiet time.
    const recent = (Date.now() - CLAUDE_QUIET_MS / 2) / 1000
    utimesSync(file, recent, recent)
    expect((await liveClaudeSessions(root, transcripts)).map(({ id }) => id)).toEqual(['killed'])
    // Past the quiet time with nothing written, it counts as stopped.
    expect(await liveClaudeSessions(root, transcripts, Date.now() + CLAUDE_QUIET_MS)).toEqual([])
  })

  it('keep a busy session listed through a long silent tool call or sub-agent', async () => {
    const minutesAgo = (minutes: number) => (Date.now() - minutes * 60_000) / 1000
    const root = config([
      { pid: process.pid, sessionId: 'working', status: 'busy', cwd: '/work/site' },
    ])
    const record = path.join(root, 'sessions', '100.json')
    const folder = path.join(root, 'projects', claudeProjectFolder('/work/site'))
    mkdirSync(folder, { recursive: true })
    const file = path.join(folder, 'working.jsonl')
    writeFileSync(file, '{}\n')
    const transcripts = (id: string, cwd: string | undefined) =>
      cwd ? [path.join(root, 'projects', claudeProjectFolder(cwd), `${id}.jsonl`)] : []
    const listed = async () => (await liveClaudeSessions(root, transcripts)).map(({ id }) => id)

    // A Bash call or test run that has written nothing for ten minutes.
    for (const written of [file, record]) utimesSync(written, minutesAgo(10), minutesAgo(10))
    expect(await listed()).toEqual(['working'])
    // Half an hour without a write: it counts as stopped.
    for (const written of [file, record]) utimesSync(written, minutesAgo(31), minutesAgo(31))
    expect(await listed()).toEqual([])

    // A sub-agent writes beside the session, not into its transcript.
    const subagents = path.join(folder, 'working', 'subagents')
    mkdirSync(subagents, { recursive: true })
    const agent = path.join(subagents, 'agent-x.jsonl')
    writeFileSync(agent, '{}\n')
    for (const written of [file, record]) utimesSync(written, minutesAgo(60), minutesAgo(60))
    utimesSync(agent, minutesAgo(1), minutesAgo(1))
    expect(await listed()).toEqual(['working'])
    utimesSync(agent, minutesAgo(31), minutesAgo(31))
    expect(await listed()).toEqual([])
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

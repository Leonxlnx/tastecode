import { spawn } from 'node:child_process'
import type { Item } from '@harness/contracts'
import type { LiveProcessInfo } from '@harness/proc/kill'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcpAdapter } from './adapter.js'
import { LeftRunningCommands } from './left-running.js'

describe('commands an agent leaves running', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const row = (pid: number, ppid: number, startedAtMs: number, comm = 'node'): LiveProcessInfo => ({
    pid,
    ppid,
    startedAt: String(startedAtMs),
    startedAtMs,
    comm,
  })
  const command = (id: string, text: string, status: Item['status']): Item => ({
    id,
    turnId: 't1',
    type: 'command',
    status,
    command: text,
    createdAt: Date.now(),
  })
  const setUp = () => {
    let live: LiveProcessInfo[] | undefined = []
    const ended: string[] = []
    const killed: number[] = []
    const left = new LeftRunningCommands({
      pid: () => 10,
      changed: (ids) => ended.push(...ids),
      list: async () => live,
      alive: (pid) => live?.some((one) => one.pid === pid) === true,
      end: (pid) => void killed.push(pid),
    })
    left.ready()
    return { left, ended, killed, now: (rows?: LiveProcessInfo[]) => (live = rows) }
  }
  /** A turn whose only command starts now and is over a second later. */
  const turn = async (left: LeftRunningCommands, id = 'c1', text = 'npm run dev') => {
    left.turnStarted()
    left.note(command(id, text, 'started'))
    vi.setSystemTime(Date.now() + 1000)
    left.note(command(id, text, 'completed'))
    vi.setSystemTime(Date.now() + 20_000)
    left.turnEnded()
    await vi.advanceTimersByTimeAsync(3000)
  }

  it('tells them by the command they were started with, until they end', async () => {
    const { left, ended, now } = setUp()
    now([
      row(10, 1, 900_000),
      row(11, 10, 900_100, 'mcp-server'),
      row(12, 10, 1_000_200),
      row(13, 12, 1_000_900),
      // Started by the agent itself long after its command, and by somebody else during it.
      row(14, 10, 1_015_000, 'language-server'),
      row(15, 1, 1_000_300),
    ])
    await turn(left)
    expect(left.rows()).toEqual([{ id: 'c1', description: 'npm run dev', kind: 'command' }])
    now([row(10, 1, 900_000), row(13, 12, 1_000_900)])
    await vi.advanceTimersByTimeAsync(5000)
    expect(left.rows()).toHaveLength(1)
    now([row(10, 1, 900_000)])
    await vi.advanceTimersByTimeAsync(5000)
    expect(left.rows()).toEqual([])
    expect(ended).toEqual(['c1'])
  })

  it('has none for a command that is over, or that only left a console host behind', async () => {
    const { left, now } = setUp()
    now([row(10, 1, 900_000), row(12, 10, 1_000_200, 'conhost.exe')])
    await turn(left)
    expect(left.rows()).toEqual([])
  })

  it('has none for the shell an agent keeps open, but for what runs in one', async () => {
    const { left, now } = setUp()
    const kept = [
      row(12, 10, 1_000_200, 'pwsh.exe'),
      row(13, 10, 1_000_300, '/bin/zsh'),
      row(14, 10, 1_000_400, '-bash'),
    ]
    now(kept)
    await turn(left)
    expect(left.rows()).toEqual([])
    now([...kept, row(20, 13, Date.now() + 200, 'node')])
    await turn(left, 'c2')
    expect(left.rows()).toMatchObject([{ id: 'c2', description: 'npm run dev' }])
  })

  // `npx` fetches a tool server first and starts it seconds later, as the first command runs.
  it.each([
    ['on Windows', {}],
    ['in the agent’s group', { pgid: 10 }],
  ])('has none for what a tool server’s launcher starts meanwhile, %s', async (_, group) => {
    vi.setSystemTime(990_000)
    const { left, now } = setUp()
    vi.setSystemTime(1_000_000)
    const agent = [row(10, 1, 985_000), row(11, 10, 986_000)]
    const helper = [row(30, 11, 992_000), row(31, 30, 1_000_100, 'cmd.exe'), row(32, 31, 1_000_300)]
    now([...agent, ...helper].map((one) => ({ ...one, ...group })))
    await turn(left)
    expect(left.rows()).toEqual([])
    const at = Date.now()
    now([...agent, ...helper, row(12, 11, at + 200)].map((one) => ({ ...one, ...group })))
    await turn(left, 'c2')
    expect(left.rows()).toMatchObject([{ id: 'c2', description: 'npm run dev' }])
  })

  it('does not take what a command left running starts later for the next command', async () => {
    const { left, now } = setUp()
    const server = row(12, 10, 1_000_200)
    now([server])
    await turn(left)
    now([server, row(13, 12, Date.now() + 200, 'esbuild')])
    await turn(left, 'c2', 'git status')
    expect(left.rows()).toMatchObject([{ id: 'c1', description: 'npm run dev' }])
  })

  // A `.cmd` shim starts the agent itself, and a quick first turn runs its command right after.
  it('never takes the agent’s own program for one, however soon its first command came', async () => {
    const { left, now } = setUp()
    now([row(10, 1, 999_300), row(11, 10, 999_350)])
    await turn(left)
    expect(left.rows()).toEqual([])
  })

  it('finds one where its start is told without the parts of a second', async () => {
    vi.setSystemTime(1_000_700)
    const { left, now } = setUp()
    now([row(10, 1, 998_000), row(11, 10, 998_000), row(12, 10, 1_000_000)])
    await turn(left)
    expect(left.rows()).toHaveLength(1)
  })

  it('stops one with what it has started since, never a process that took its number', async () => {
    const { left, ended, killed, now } = setUp()
    now([row(12, 10, 1_000_200), row(13, 10, 1_000_300)])
    await turn(left)
    now([row(12, 10, 1_000_200), row(20, 12, 1_050_000), row(13, 1, 2_000_000)])
    await left.stop('c1')
    expect(killed).toEqual([12, 20])
    expect(ended).toEqual(['c1'])
  })

  // Windows gives a number out again, and a child keeps the one of its dead parent.
  it('never stops what an earlier owner of its number had started', async () => {
    const { left, killed, now } = setUp()
    const live = [row(12, 10, 1_000_200), row(500, 12, 4_000), row(501, 500, 5_000)]
    now(live)
    await turn(left)
    now([...live, row(20, 12, 1_050_000)])
    await left.stop('c1')
    expect(killed).toEqual([12, 20])
  })

  it('keeps one it could not stop, as nobody could say what runs', async () => {
    const { left, ended, killed, now } = setUp()
    now([row(12, 10, 1_000_200)])
    await turn(left)
    now(undefined)
    await expect(left.stop('c1')).rejects.toThrow('could not be stopped')
    expect({ rows: left.rows().length, ended, killed }).toEqual({ rows: 1, ended: [], killed: [] })
    now([row(12, 10, 1_000_200)])
    await left.stop('c1')
    expect({ rows: left.rows().length, ended, killed }).toEqual({
      rows: 0,
      ended: ['c1'],
      killed: [12],
    })
  })

  it('forgets them with the agent’s process', async () => {
    const { left, now } = setUp()
    now([row(12, 10, 1_000_200)])
    left.note(command('c1', 'npm run dev', 'started'))
    left.turnEnded()
    left.clear()
    await vi.advanceTimersByTimeAsync(3000)
    expect(left.rows()).toEqual([])
  })
})

/** Starts a server when asked and says at once that the command is done. */
const AGENT = `
  const { spawn } = require('node:child_process')
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
  const tool = (update) => send({ method: 'session/update', params: { sessionId: 's1', update } })
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (method === 'initialize') return send({ id, result: { protocolVersion: 1 } })
    if (method === 'session/new') return send({ id, result: { sessionId: 's1' } })
    if (method !== 'session/prompt') return send({ id, result: {} })
    const call = { toolCallId: 'c1', kind: 'execute', title: 'serve', rawInput: { command: 'serve' } }
    tool({ sessionUpdate: 'tool_call', status: 'in_progress', ...call })
    spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
    setTimeout(() => {
      tool({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' })
      send({ id, result: { stopReason: 'end_turn' } })
    }, 300)
  })`

it('keeps the chat at work for a server its agent started, until it is stopped', async () => {
  const adapter = new AcpAdapter('mine', {
    name: 'Mine',
    command: process.execPath,
    args: [],
    spawn: () => spawn(process.execPath, ['-e', AGENT], { windowsHide: true }),
  })
  try {
    const thread = await adapter.startThread(process.cwd())
    const seen = new Promise<void>((resolve) => {
      adapter.onBackgroundWorkChanged(() => adapter.hasBackgroundWork() && resolve())
    })
    await adapter.sendTurn(thread.id, 'Serve it')
    await seen
    const [task] = adapter.backgroundTasks()
    expect(task?.description).toBe('serve')
    expect(adapter.reportsBackgroundWork()).toBe(false)
    await adapter.stopBackgroundTask(task!.id)
    expect(adapter.hasBackgroundWork()).toBe(false)
  } finally {
    await adapter.dispose()
  }
}, 60_000)

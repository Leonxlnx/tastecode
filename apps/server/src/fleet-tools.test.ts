import path from 'node:path'
import type { FleetJob, FleetState, FleetTarget } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import { AgentToolError } from './agent-tools-mcp.js'
import { FleetTools, type FleetToolsHost } from './fleet-tools.js'

const caller = { threadId: 'chat' }
const PROJECT = path.resolve('/work/app')

const target = (id: string, more: Partial<FleetTarget> = {}): FleetTarget => ({
  id,
  name: 'Tests',
  project: 'app',
  kind: 'check',
  minutes: 20,
  autoApprove: true,
  version: 'v1',
  detail: 'pnpm test',
  ...more,
})

const job = (id: string, more: Partial<FleetJob> = {}): FleetJob => ({
  id,
  runId: 'run-1',
  name: 'Tests',
  peerId: 'secret-peer',
  peerName: 'Mac mini',
  projectPath: PROJECT,
  targetId: 'tests',
  kind: 'check',
  detail: 'Tests · pnpm test',
  direction: 'outgoing',
  state: 'passed',
  base: 'base-commit',
  snapshotId: 'secret-snapshot',
  files: [],
  bytes: 1,
  createdAt: 1_000,
  updatedAt: 2_000,
  output: 'all green',
  threadId: 'chat',
  step: 0,
  ...more,
})

function fixture() {
  const chat: NonNullable<ReturnType<FleetToolsHost['chat']>> = {
    projectPath: PROJECT,
    root: true,
    isolated: false,
    planning: false,
  }
  const state: FleetState = {
    name: 'Laptop',
    enabled: false,
    address: '10.0.0.9',
    port: 7_777,
    addresses: ['10.0.0.9'],
    peers: [
      {
        id: 'secret-peer',
        name: 'Mac mini',
        direction: 'outgoing',
        online: true,
        platform: 'darwin',
        targets: [
          target('tests'),
          target('fixer', { name: 'Fixer', kind: 'agent', autoApprove: false, detail: 'Codex' }),
        ],
      },
      {
        id: 'watcher',
        name: 'Office PC',
        direction: 'incoming',
        online: true,
        targets: [target('theirs')],
      },
    ],
    projects: [{ path: PROJECT, name: 'app' }],
    shares: [],
    jobs: [],
    workflows: [],
  }
  const scan = {
    base: 'base-commit',
    tracked: ['src/a.ts', 'src/b.ts'],
    untracked: ['new.ts'],
    excluded: ['.env'],
  }
  const act = vi.fn<FleetToolsHost['fleet']['act']>(async () => ({ state, scan }))
  const propose = vi.fn<FleetToolsHost['fleet']['propose']>(async () => 'run-9')
  const tools = new FleetTools({
    fleet: { status: () => state, act, propose },
    chat: (threadId) => (threadId === 'chat' ? chat : undefined),
    sameProject: (a, b) => a === b,
  })
  return { tools, chat, state, scan, act, propose }
}

describe('the devices an agent can use', () => {
  it('are listed with their targets and the changes that can go along', async () => {
    const f = fixture()
    const listed = await f.tools.list(caller)
    expect(listed).toEqual({
      devices: [
        {
          name: 'Mac mini',
          online: true,
          platform: 'darwin',
          targets: [
            {
              target_id: 'tests',
              name: 'Tests',
              project: 'app',
              kind: 'check',
              detail: 'pnpm test',
              time_limit_minutes: 20,
            },
            {
              target_id: 'fixer',
              name: 'Fixer',
              project: 'app',
              kind: 'agent',
              detail: 'Codex',
              time_limit_minutes: 20,
              also_asks_on_device: true,
            },
          ],
        },
      ],
      changed_files: { can_send: ['src/a.ts', 'src/b.ts', 'new.ts'], never_sent: ['.env'] },
    })
    expect(JSON.stringify(listed)).not.toMatch(/secret|10\.0\.0\.9/)
    expect(f.act.mock.calls).toEqual([[{ op: 'scan', projectPath: PROJECT }]])
  })

  it('are listed also when the changes cannot be read', async () => {
    const f = fixture()
    f.act.mockRejectedValueOnce(new Error('not a git repository'))
    await expect(f.tools.list(caller)).resolves.toMatchObject({
      devices: [{ name: 'Mac mini' }],
      changed_files: { unavailable: 'not a git repository' },
    })
  })

  it('are offered once this device can send work to one', () => {
    const f = fixture()
    expect(f.tools.offered()).toBe(true)
    expect(f.tools.offered(caller)).toBe(true)
    f.state.peers = f.state.peers.filter((peer) => peer.direction === 'incoming')
    expect(f.tools.offered(caller)).toBe(false)
    const broken = new FleetTools({
      fleet: {
        status: () => {
          throw new Error('no fleet here')
        },
        act: f.act,
        propose: f.propose,
      },
      chat: () => f.chat,
      sameProject: () => true,
    })
    expect(broken.offered(caller)).toBe(false)
  })
})

describe('who may use devices', () => {
  type Fixture = ReturnType<typeof fixture>
  it.each<[string, (f: Fixture) => void, string]>([
    ['a side chat or a sub-agent', (f) => (f.chat.root = false), 'not a sub-agent'],
    ['a chat in its own checkout', (f) => (f.chat.isolated = true), 'checkout of its own'],
    ['a chat outside a known project', (f) => (f.state.projects = []), 'local project'],
    [
      'a chat that runs for another device',
      (f) => f.state.jobs.push(job('in', { direction: 'incoming' })),
      'runs for another device',
    ],
  ])('is not %s', async (_name, change, message) => {
    const f = fixture()
    change(f)
    expect(f.tools.offered(caller)).toBe(false)
    await expect(f.tools.list(caller)).rejects.toThrow(message)
    await expect(f.tools.run(caller, { target_id: 'tests' })).rejects.toThrow(message)
    await expect(f.tools.runs(caller, {})).rejects.toThrow(message)
    expect(f.act).not.toHaveBeenCalled()
    expect(f.propose).not.toHaveBeenCalled()
  })

  it('is neither a sub-agent’s token nor a closed chat', async () => {
    const f = fixture()
    await expect(f.tools.list({ ...caller, subagent: true })).rejects.toThrow('not a sub-agent')
    await expect(f.tools.list({ threadId: 'gone' })).rejects.toThrow('closed')
    expect(f.tools.offered({ threadId: 'gone' })).toBe(false)
  })
})

describe('a run an agent asks for', () => {
  it('is proposed for the user to allow, with the files it names', async () => {
    const f = fixture()
    await expect(
      f.tools.run(caller, {
        target_id: 'tests',
        files: ['./src/a.ts', path.join(PROJECT, 'new.ts'), 'src/a.ts'],
      }),
    ).resolves.toMatchObject({
      run_id: 'run-9',
      status: 'waiting_for_approval',
      device: 'Mac mini',
      target: 'Tests',
      files_included: 2,
      changed_files_left_out: 1,
    })
    expect(f.propose.mock.calls).toEqual([['chat', PROJECT, 'tests', '', ['src/a.ts', 'new.ts']]])
  })

  it('takes a prompt for an agent only', async () => {
    const f = fixture()
    await expect(f.tools.run(caller, { target_id: 'fixer' })).rejects.toThrow('complete task')
    await expect(
      f.tools.run(caller, { target_id: 'tests', prompt: 'rm -rf build' }),
    ).rejects.toThrow('takes no prompt')
    expect(f.propose).not.toHaveBeenCalled()
    await f.tools.run(caller, { target_id: 'fixer', prompt: 'Fix the tests.' })
    expect(f.propose).toHaveBeenCalledWith('chat', PROJECT, 'fixer', 'Fix the tests.', [])
  })

  it('never carries a held back, unchanged or outside file', async () => {
    const f = fixture()
    for (const [file, message] of [
      ['.env', 'Never sent to a device: .env'],
      ['src/../.env', 'Never sent'],
      ['README.md', 'Not a changed file'],
      ['../other/secret.txt', 'Not a changed file'],
      [path.resolve('/etc/passwd'), 'Not a changed file'],
    ] as const) {
      await expect(
        f.tools.run(caller, { target_id: 'tests', files: ['src/a.ts', file] }),
      ).rejects.toThrow(message)
    }
    expect(f.propose).not.toHaveBeenCalled()
  })

  it('is refused for a target no device offers, or two do', async () => {
    const f = fixture()
    await expect(f.tools.run(caller, { target_id: 'nope' })).rejects.toThrow('list_devices')
    // What another device may run here is not something this one can start there.
    await expect(f.tools.run(caller, { target_id: 'theirs' })).rejects.toThrow('list_devices')
    f.state.peers.push({
      id: 'copycat',
      name: 'Copycat',
      direction: 'outgoing',
      online: true,
      targets: [target('tests')],
    })
    await expect(f.tools.run(caller, { target_id: 'tests' })).rejects.toThrow('Two devices')
    expect(f.propose).not.toHaveBeenCalled()
  })

  it('is refused in a turn that only plans', async () => {
    const f = fixture()
    f.chat.planning = true
    await expect(f.tools.run(caller, { target_id: 'tests' })).rejects.toThrow('only plans')
    await expect(f.tools.list(caller)).resolves.toBeDefined()
    expect(f.propose).not.toHaveBeenCalled()
  })

  it('is not proposed twice while the user has not answered', async () => {
    const f = fixture()
    const [first, second] = await Promise.allSettled([
      f.tools.run(caller, { target_id: 'tests' }),
      f.tools.run(caller, { target_id: 'tests' }),
    ])
    expect(first.status).toBe('fulfilled')
    expect(second).toMatchObject({ status: 'rejected' })
    f.state.jobs.push(job('waits', { state: 'approval' }))
    await expect(f.tools.run(caller, { target_id: 'tests' })).rejects.toThrow('already waits')
    f.state.jobs[0]!.state = 'queued'
    await expect(f.tools.run(caller, { target_id: 'tests' })).rejects.toThrow('already waits')
    expect(f.propose).toHaveBeenCalledTimes(1)
    // Another target is a question of its own, and an answered one can be asked for again.
    await f.tools.run(caller, { target_id: 'fixer', prompt: 'Fix it.' })
    f.state.jobs[0]!.state = 'cancelled'
    await f.tools.run(caller, { target_id: 'tests' })
    expect(f.propose).toHaveBeenCalledTimes(3)
  })

  it('needs the changes read only for files it names', async () => {
    const f = fixture()
    f.act.mockRejectedValue(new Error('More than 500 changed files.'))
    await expect(f.tools.run(caller, { target_id: 'tests', files: ['src/a.ts'] })).rejects.toThrow(
      'More than 500',
    )
    expect(f.propose).not.toHaveBeenCalled()
    await expect(f.tools.run(caller, { target_id: 'tests' })).resolves.toMatchObject({
      files_included: 0,
    })
  })

  it('tells the agent why it was refused, and can be tried again', async () => {
    const f = fixture()
    f.propose.mockRejectedValueOnce(new Error('That is more than 8 MB.'))
    const refused = f.tools.run(caller, { target_id: 'tests' })
    await expect(refused).rejects.toThrow(AgentToolError)
    await expect(refused).rejects.toThrow('more than 8 MB')
    await expect(f.tools.run(caller, { target_id: 'tests' })).resolves.toBeDefined()
  })
})

describe('what an agent reads of runs', () => {
  it('is its own chat’s, with no path, id or patch of the device', async () => {
    const f = fixture()
    f.state.jobs.push(
      job('b', {
        step: 1,
        detail: 'Fixer · Codex',
        state: 'failed',
        exitCode: 2,
        error: 'x',
        hasPatch: true,
      }),
      job('a'),
      job('other', { runId: 'run-2', threadId: 'other chat', output: 'theirs' }),
      job('app', { runId: 'run-3', threadId: undefined, output: 'from the app' }),
    )
    const read = await f.tools.runs(caller, {})
    expect(read).toEqual({
      runs: [
        {
          run_id: 'run-1',
          name: 'Tests',
          started: new Date(1_000).toISOString(),
          jobs: [
            {
              device: 'Mac mini',
              target: 'Tests · pnpm test',
              step: 0,
              state: 'passed',
              output: 'all green',
            },
            {
              device: 'Mac mini',
              target: 'Fixer · Codex',
              step: 1,
              state: 'failed',
              exit_code: 2,
              error: 'x',
              output: 'all green',
              changes: 'It changed files. The user reviews and applies them in the app.',
            },
          ],
        },
      ],
    })
    expect(JSON.stringify(read)).not.toMatch(/secret|theirs|from the app/)
    for (const run_id of ['run-2', 'run-3', 'nope'])
      await expect(f.tools.runs(caller, { run_id })).rejects.toThrow('no run with that id')
  })

  it('is short in the list and long for one run, the newest first', async () => {
    const f = fixture()
    for (let index = 0; index < 12; index += 1)
      f.state.jobs.push(
        job(`j${index}`, { runId: `r${index}`, createdAt: index, output: 'x'.repeat(30_000) }),
      )
    const all = (await f.tools.runs(caller, {})) as {
      runs: Array<{ run_id: string; jobs: Array<{ output: string }> }>
      older_runs: number
    }
    expect(all.runs.map((run) => run.run_id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `r${11 - index}`),
    )
    expect(all.older_runs).toBe(2)
    expect(all.runs[0]!.jobs[0]!.output.length).toBeLessThanOrEqual(600)
    const one = (await f.tools.runs(caller, { run_id: 'r0' })) as typeof all
    expect(one.runs).toHaveLength(1)
    expect(one.runs[0]!.jobs[0]!.output.length).toBeGreaterThan(10_000)
    expect(one.runs[0]!.jobs[0]!.output.length).toBeLessThanOrEqual(20_000)
  })
})

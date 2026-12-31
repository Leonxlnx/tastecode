import type { JsonRpcValue } from '@harness/proc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'

const proc = vi.hoisted(() => ({ rpc: undefined as FakeCodexRpc | undefined }))

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      if (!proc.rpc) throw new Error('fake Codex RPC was not installed')
      return proc.rpc
    }
  },
}))

const THREAD = 'thread-bg'

function commandItem(
  id: string,
  command: string,
  options: { processId?: string | null; status?: string; exitCode?: number | null } = {},
): JsonRpcValue {
  return {
    type: 'commandExecution',
    id,
    command,
    cwd: '/project',
    processId: options.processId === undefined ? 'pid-default' : options.processId,
    status: options.status ?? 'inProgress',
    aggregatedOutput: null,
    exitCode: options.exitCode ?? null,
    durationMs: null,
  }
}

const adapters: CodexAdapter[] = []

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
})

async function setupAdapter(
  handler?: (method: string, params: unknown) => JsonRpcValue | Promise<JsonRpcValue>,
) {
  let turnCounter = 0
  const rpc = new FakeCodexRpc((method, params) => {
    if (method === 'thread/start') return { thread: { id: THREAD }, model: 'gpt-6.3' }
    if (method === 'turn/start') return { turn: { id: `turn-${++turnCounter}` } }
    if (handler) return handler(method, params)
    return {}
  })
  proc.rpc = rpc
  const adapter = new CodexAdapter()
  adapters.push(adapter)
  await adapter.start()
  await adapter.startThread('/project')
  return { adapter, rpc }
}

function emitStarted(rpc: FakeCodexRpc, turnId: string, item: JsonRpcValue, at = 1_000) {
  rpc.emitNotification('item/started', { threadId: THREAD, turnId, item, startedAtMs: at })
}

function emitCompleted(rpc: FakeCodexRpc, turnId: string, item: JsonRpcValue, at = 2_000) {
  rpc.emitNotification('item/completed', { threadId: THREAD, turnId, item, completedAtMs: at })
}

function emitTurnCompleted(
  rpc: FakeCodexRpc,
  turnId: string,
  status: 'completed' | 'failed' | 'interrupted',
) {
  rpc.emitNotification('turn/completed', {
    threadId: THREAD,
    turn: { id: turnId, status },
  })
}

describe('Codex Stop terminates stopped-turn commands without touching earlier turns (S017)', () => {
  it('terminates only the stopped turn command and preserves a dev server from an earlier turn', async () => {
    const liveTerminals = new Map<string, { itemId: string; processId: string; command: string }>([
      ['exec-dev', { itemId: 'exec-dev', processId: '101', command: 'npm run dev' }],
      ['exec-migrate', { itemId: 'exec-migrate', processId: '202', command: 'npm run migrate' }],
    ])
    const terminated: Array<{ threadId: string; processId: string }> = []
    const { adapter, rpc } = await setupAdapter((method, params) => {
      if (method === 'thread/backgroundTerminals/list') {
        return { data: [...liveTerminals.values()], nextCursor: null }
      }
      if (method === 'thread/backgroundTerminals/terminate') {
        const p = params as { threadId: string; processId: string }
        terminated.push(p)
        for (const [key, term] of liveTerminals) {
          if (term.processId === p.processId) liveTerminals.delete(key)
        }
        return {}
      }
      return {}
    })

    // Turn 1 starts a dev server and completes while it stays alive.
    const turn1 = await adapter.sendTurn(THREAD, 'start dev server')
    emitStarted(rpc, turn1, commandItem('exec-dev', 'npm run dev', { processId: '101' }))
    emitTurnCompleted(rpc, turn1, 'completed')
    await vi.waitFor(() => {
      expect(adapter.hasBackgroundWork()).toBe(true)
      expect(adapter.backgroundTasks()).toMatchObject([
        { id: 'exec-dev', description: 'npm run dev' },
      ])
    })

    // Turn 2 runs a long foreground command; user presses Stop.
    const turn2 = await adapter.sendTurn(THREAD, 'run migration')
    emitStarted(rpc, turn2, commandItem('exec-migrate', 'npm run migrate', { processId: '202' }))
    await adapter.interrupt(THREAD)
    emitTurnCompleted(rpc, turn2, 'interrupted')

    expect(terminated).toEqual([{ threadId: THREAD, processId: '202' }])
    expect(rpc.calls.map((c) => c.method)).not.toContain('thread/backgroundTerminals/clean')
    // Turn 1's dev server stays alive and listed.
    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(adapter.backgroundTasks()).toMatchObject([
      { id: 'exec-dev', description: 'npm run dev' },
    ])
  })

  it('discovers processId from backgroundTerminals/list when item/started omits it', async () => {
    const terminated: Array<{ threadId: string; processId: string }> = []
    const { adapter, rpc } = await setupAdapter((method, params) => {
      if (method === 'thread/backgroundTerminals/list') {
        return {
          data: [{ itemId: 'exec-long', processId: '303', command: 'sleep 60' }],
          nextCursor: null,
        }
      }
      if (method === 'thread/backgroundTerminals/terminate') {
        terminated.push(params as { threadId: string; processId: string })
        return {}
      }
      return {}
    })

    const turn1 = await adapter.sendTurn(THREAD, 'run slow command')
    emitStarted(rpc, turn1, commandItem('exec-long', 'sleep 60', { processId: null }))
    await adapter.interrupt(THREAD)
    emitTurnCompleted(rpc, turn1, 'interrupted')

    expect(terminated).toEqual([{ threadId: THREAD, processId: '303' }])
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(adapter.backgroundTasks()).toEqual([])
  })

  it('terminates stopped-turn commands even if turn/completed arrives while turn/interrupt is in flight', async () => {
    const terminated: Array<{ threadId: string; processId: string }> = []
    let finishInterrupt!: () => void
    const { adapter, rpc } = await setupAdapter((method, params) => {
      if (method === 'turn/interrupt') {
        return new Promise<JsonRpcValue>((resolve) => {
          finishInterrupt = () => resolve({})
        })
      }
      if (method === 'thread/backgroundTerminals/list') {
        return {
          data: [{ itemId: 'exec-race', processId: '404', command: 'npm test' }],
          nextCursor: null,
        }
      }
      if (method === 'thread/backgroundTerminals/terminate') {
        terminated.push(params as { threadId: string; processId: string })
        return {}
      }
      return {}
    })

    const turn1 = await adapter.sendTurn(THREAD, 'run tests')
    emitStarted(rpc, turn1, commandItem('exec-race', 'npm test', { processId: '404' }))
    const stopping = adapter.interrupt(THREAD)
    await vi.waitFor(() => expect(finishInterrupt).toBeDefined())

    // Codex sends turn/completed before answering turn/interrupt.
    emitTurnCompleted(rpc, turn1, 'interrupted')
    finishInterrupt()
    await stopping

    expect(terminated).toEqual([{ threadId: THREAD, processId: '404' }])
    expect(adapter.hasBackgroundWork()).toBe(false)
  })

  it('ends what a turn left running when Codex refuses the Stop because the turn is over', async () => {
    const terminated: string[] = []
    let refuse!: () => void
    const { adapter, rpc } = await setupAdapter((method, params) => {
      if (method === 'turn/interrupt') {
        return new Promise<JsonRpcValue>((_resolve, reject) => {
          refuse = () => reject(new Error('no active turn to interrupt'))
        })
      }
      if (method === 'thread/backgroundTerminals/terminate') {
        terminated.push((params as { processId: string }).processId)
      }
      if (method === 'thread/backgroundTerminals/list') return { data: [], nextCursor: null }
      return {}
    })
    const turn1 = await adapter.sendTurn(THREAD, 'start dev server')
    emitStarted(rpc, turn1, commandItem('exec-dev', 'npm run dev', { processId: '101' }))
    const stopping = adapter.interrupt(THREAD)
    await vi.waitFor(() => expect(refuse).toBeDefined())
    emitTurnCompleted(rpc, turn1, 'completed')
    refuse()
    await expect(stopping).resolves.toBeUndefined()
    expect(terminated).toEqual(['101'])
    expect(adapter.hasBackgroundWork()).toBe(false)
  })

  it('keeps the server of a turn that goes on after a refused Stop', async () => {
    const terminated: string[] = []
    const { adapter, rpc } = await setupAdapter((method, params) => {
      if (method === 'turn/interrupt') return Promise.reject(new Error('not now'))
      if (method === 'thread/backgroundTerminals/list') {
        return {
          data: [{ itemId: 'exec-dev', processId: '101', command: 'npm run dev' }],
          nextCursor: null,
        }
      }
      if (method === 'thread/backgroundTerminals/terminate') {
        terminated.push((params as { processId: string }).processId)
      }
      return {}
    })
    const turn1 = await adapter.sendTurn(THREAD, 'start dev server')
    emitStarted(rpc, turn1, commandItem('exec-dev', 'npm run dev', { processId: '101' }))
    await expect(adapter.interrupt(THREAD)).rejects.toThrow('not now')
    emitTurnCompleted(rpc, turn1, 'completed')
    await vi.waitFor(() =>
      expect(adapter.backgroundTasks()).toMatchObject([
        { id: 'exec-dev', description: 'npm run dev' },
      ]),
    )
    expect(terminated).toEqual([])
  })

  it('surfaces a stopped-turn survivor in backgroundTasks so the user can end it individually', async () => {
    let failOnce = true
    const terminated: string[] = []
    const { adapter, rpc } = await setupAdapter((method, params) => {
      if (method === 'thread/backgroundTerminals/list') {
        return {
          data: [
            { itemId: 'exec-dev', processId: '101', command: 'npm run dev' },
            { itemId: 'exec-stubborn', processId: '505', command: 'deploy.sh' },
          ],
          nextCursor: null,
        }
      }
      if (method === 'thread/backgroundTerminals/terminate') {
        const p = params as { processId: string }
        if (p.processId === '505' && failOnce) {
          failOnce = false
          return Promise.reject(new Error('temporary terminate failure'))
        }
        terminated.push(p.processId)
        return {}
      }
      return {}
    })

    const turn1 = await adapter.sendTurn(THREAD, 'start dev')
    emitStarted(rpc, turn1, commandItem('exec-dev', 'npm run dev', { processId: '101' }))
    emitTurnCompleted(rpc, turn1, 'completed')

    const turn2 = await adapter.sendTurn(THREAD, 'deploy')
    emitStarted(rpc, turn2, commandItem('exec-stubborn', 'deploy.sh', { processId: '505' }))
    // Stop resolves cleanly (does not throw and force process kill) while surfacing the survivor.
    await expect(adapter.interrupt(THREAD)).resolves.toBeUndefined()
    emitTurnCompleted(rpc, turn2, 'interrupted')

    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(adapter.backgroundTasks()).toMatchObject([
      { id: 'exec-dev', description: 'npm run dev' },
      { id: 'exec-stubborn', description: 'deploy.sh' },
    ])

    // User ends only the survivor; the earlier dev server stays running.
    await adapter.stopBackgroundTask('exec-stubborn')
    expect(terminated).toEqual(['505'])
    expect(adapter.backgroundTasks()).toMatchObject([
      { id: 'exec-dev', description: 'npm run dev' },
    ])
    expect(adapter.hasBackgroundWork()).toBe(true)
  })
})

describe('Codex background servers and subagents keep the runtime alive (S092)', () => {
  it('tracks a dev server outliving its turn, clears on late item/completed, and reports changes', async () => {
    const { adapter, rpc } = await setupAdapter((method) => {
      if (method === 'thread/backgroundTerminals/list') {
        return {
          data: [{ itemId: 'exec-server', processId: '700', command: 'python3 -m http.server' }],
          nextCursor: null,
        }
      }
      return {}
    })

    const workStates: boolean[] = []
    const taskSnapshots: Array<ReadonlyArray<{ id: string; description: string }>> = []
    adapter.onBackgroundWorkChanged(() => workStates.push(adapter.hasBackgroundWork()))
    adapter.onBackgroundTasksChanged(() => taskSnapshots.push(adapter.backgroundTasks()))

    const turn1 = await adapter.sendTurn(THREAD, 'start server')
    emitStarted(
      rpc,
      turn1,
      commandItem('exec-server', 'python3 -m http.server', { processId: '700' }),
    )
    // Not a background task while the turn is still running.
    expect(adapter.hasBackgroundWork()).toBe(false)

    emitTurnCompleted(rpc, turn1, 'completed')
    // Immediately held synchronously so idle retention cannot drop it.
    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(adapter.backgroundTasks()).toMatchObject([
      { id: 'exec-server', description: 'python3 -m http.server' },
    ])
    expect(workStates).toEqual([true])

    // Late completion arrives when the server exits.
    emitCompleted(
      rpc,
      turn1,
      commandItem('exec-server', 'python3 -m http.server', {
        processId: '700',
        status: 'completed',
        exitCode: 0,
      }),
    )
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(adapter.backgroundTasks()).toEqual([])
    expect(workStates).toEqual([true, false])
    expect(taskSnapshots.at(-1)).toEqual([])
  })

  it('prunes an unfinished command when backgroundTerminals/list confirms no live process', async () => {
    const { adapter, rpc } = await setupAdapter((method) => {
      if (method === 'thread/backgroundTerminals/list') {
        return { data: [], nextCursor: null }
      }
      return {}
    })

    const workStates: boolean[] = []
    adapter.onBackgroundWorkChanged(() => workStates.push(adapter.hasBackgroundWork()))

    const turn1 = await adapter.sendTurn(THREAD, 'run quick server')
    emitStarted(rpc, turn1, commandItem('exec-gone', 'npm run dev', { processId: '800' }))
    emitTurnCompleted(rpc, turn1, 'completed')

    await vi.waitFor(() => {
      expect(adapter.hasBackgroundWork()).toBe(false)
      expect(adapter.backgroundTasks()).toEqual([])
    })
    expect(workStates).toEqual([true, false])
  })

  it('stops a background server via stopBackgroundTask and reports lost tasks on dispose', async () => {
    const terminated: Array<{ threadId: string; processId: string }> = []
    const { adapter, rpc } = await setupAdapter((method, params) => {
      if (method === 'thread/backgroundTerminals/list') {
        return {
          data: [
            { itemId: 'exec-a', processId: '901', command: 'npm run dev' },
            { itemId: 'exec-b', processId: '902', command: 'npm run watch' },
          ],
          nextCursor: null,
        }
      }
      if (method === 'thread/backgroundTerminals/terminate') {
        terminated.push(params as { threadId: string; processId: string })
        return {}
      }
      return {}
    })

    const lostReports: Array<readonly string[]> = []
    adapter.onBackgroundTasksLost((tasks) => lostReports.push(tasks))

    const turn1 = await adapter.sendTurn(THREAD, 'start dev and watch')
    emitStarted(rpc, turn1, commandItem('exec-a', 'npm run dev', { processId: '901' }))
    emitStarted(rpc, turn1, commandItem('exec-b', 'npm run watch', { processId: '902' }))
    emitTurnCompleted(rpc, turn1, 'completed')

    await adapter.stopBackgroundTask('exec-a')
    expect(terminated).toEqual([{ threadId: THREAD, processId: '901' }])
    expect(adapter.backgroundTasks()).toMatchObject([
      { id: 'exec-b', description: 'npm run watch' },
    ])
    // Stopping an already-ended task is a no-op.
    await expect(adapter.stopBackgroundTask('exec-a')).resolves.toBeUndefined()

    // Disposing while exec-b still runs reports it in backgroundTasksLost.
    await adapter.dispose()
    expect(lostReports).toEqual([['npm run watch']])
    expect(adapter.hasBackgroundWork()).toBe(false)
  })

  it('keeps background work held while a Codex subagent runs past parent turn completion', async () => {
    const { adapter, rpc } = await setupAdapter()
    const lostReports: Array<readonly string[]> = []
    adapter.onBackgroundTasksLost((tasks) => lostReports.push(tasks))

    const turn1 = await adapter.sendTurn(THREAD, 'delegate audit')
    rpc.emitNotification('thread/started', {
      thread: { id: 'child-1', parentThreadId: THREAD, agentNickname: 'Scout', agentRole: null },
    })
    emitCompleted(rpc, turn1, {
      type: 'collabAgentToolCall',
      id: 'call-spawn',
      tool: 'spawnAgent',
      status: 'completed',
      senderThreadId: THREAD,
      receiverThreadIds: ['child-1'],
      prompt: 'Audit the reducer',
      model: null,
      reasoningEffort: null,
      agentsStates: { 'child-1': { status: 'running', message: null } },
    })
    emitTurnCompleted(rpc, turn1, 'completed')

    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(adapter.backgroundAgents()).toEqual([
      { id: 'child-1', description: 'Audit the reducer' },
    ])

    // Completing the subagent releases background work.
    rpc.emitNotification('turn/completed', {
      threadId: 'child-1',
      turn: { id: 'child-turn-1', status: 'completed', durationMs: 500, items: [] },
    })
    expect(adapter.hasBackgroundWork()).toBe(false)
    expect(adapter.backgroundAgents()).toEqual([])
    expect(lostReports).toEqual([])
  })

  it('reports running subagents as lost when the process disconnects', async () => {
    const { adapter, rpc } = await setupAdapter()
    const lostReports: Array<readonly string[]> = []
    adapter.onBackgroundTasksLost((tasks) => lostReports.push(tasks))

    const turn1 = await adapter.sendTurn(THREAD, 'delegate audit')
    rpc.emitNotification('thread/started', {
      thread: { id: 'child-2', parentThreadId: THREAD, agentNickname: 'Scout', agentRole: null },
    })
    emitCompleted(rpc, turn1, {
      type: 'collabAgentToolCall',
      id: 'call-spawn-2',
      tool: 'spawnAgent',
      status: 'completed',
      senderThreadId: THREAD,
      receiverThreadIds: ['child-2'],
      prompt: 'Scan logs',
      model: null,
      reasoningEffort: null,
      agentsStates: { 'child-2': { status: 'running', message: null } },
    })
    emitTurnCompleted(rpc, turn1, 'completed')

    expect(adapter.hasBackgroundWork()).toBe(true)
    await adapter.dispose()
    expect(lostReports).toEqual([['Scan logs']])
  })
})

describe('how a background command ended', () => {
  it('is told from its completed item, before the list loses it or after', async () => {
    const live = [{ itemId: 'exec-a', processId: '1', command: 'npm test' }]
    const { adapter, rpc } = await setupAdapter((method) =>
      method === 'thread/backgroundTerminals/list' ? { data: live, nextCursor: null } : {},
    )
    const ends: unknown[] = []
    adapter.on('backgroundTaskEnded', (end) => ends.push([end, adapter.backgroundTasks().length]))
    const turn = await adapter.sendTurn(THREAD, 'go')
    for (const id of ['exec-a', 'exec-b', 'exec-c'])
      emitStarted(rpc, turn, commandItem(id, 'npm test', { processId: '1' }))
    emitCompleted(rpc, turn, commandItem('exec-c', 'npm test', { exitCode: 0 }))
    emitTurnCompleted(rpc, turn, 'completed')
    // Codex' own list has only the first: the second is over, and its item comes later.
    await vi.waitFor(() => expect(adapter.backgroundTasks()).toHaveLength(1))
    const failed = commandItem('exec-b', 'npm test', { status: 'failed', exitCode: 1 })
    emitCompleted(rpc, turn, {
      ...(failed as object),
      aggregatedOutput: '2 failed',
    } as JsonRpcValue)
    emitCompleted(
      rpc,
      turn,
      commandItem('exec-a', 'npm test', { status: 'completed', exitCode: 0 }),
    )
    expect(ends).toEqual([
      [{ id: 'exec-b', how: 'failed', exitCode: 1, output: '2 failed' }, 1],
      [{ id: 'exec-a', how: 'done', exitCode: 0 }, 1],
    ])
    expect(adapter.backgroundTasks()).toEqual([])
  })
})

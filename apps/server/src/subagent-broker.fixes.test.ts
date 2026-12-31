import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DomainEvent } from '@harness/contracts'
import {
  SubagentBroker,
  type SubagentChildSpec,
  type SubagentHost,
  type SubagentOutcome,
  type SubagentParent,
} from './subagent-broker.js'
import type { SubagentRunOptions } from './subagent-runs.js'
import { Store } from './store.js'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

function createFixture(
  options: {
    store?: Store
    backgroundWorkGraceMs?: number
    backgroundWorkMaxMs?: number
  } = {},
) {
  const store = options.store ?? new Store(':memory:')
  const recorded: Array<{ parentThreadId: string; event: DomainEvent }> = []
  const created: SubagentChildSpec[] = []
  const sent: Array<{ threadId: string; task: string; plan?: true }> = []
  const stopped: string[] = []
  const released: string[] = []
  const woken: Array<{ threadId: string; plan?: true }> = []
  const savedOptions: Array<{ itemId: string; options: SubagentRunOptions | undefined }> = []
  const steered: Array<{ threadId: string; text: string }> = []
  const backgroundWork = new Set<string>()
  const wakeModes = new Map<string, 'hold' | 'plan' | 'normal'>()
  let steerResult = false
  let clock = 1_000
  type Scenario = {
    parent: SubagentParent
    outcome: SubagentOutcome
    outcomes: Map<string, SubagentOutcome>
  }
  const state: Scenario = {
    parent: {
      provider: 'claude-code',
      providerName: 'Claude Code',
      turnId: 'turn-1',
      approval: 'full',
    },
    outcome: { answer: 'All done.', changedPaths: ['src/a.ts'] },
    outcomes: new Map(),
  }

  const host: SubagentHost = {
    parent: () => state.parent,
    choices: () => [
      {
        provider: 'codex',
        name: 'Codex',
        models: [{ id: 'gpt-5.5', name: 'GPT-5.5', default: true }],
      },
      {
        provider: 'claude-code',
        name: 'Claude Code',
        models: [{ id: 'opus', name: 'Opus 5.5', default: true }],
      },
    ],
    otherProvidersAllowed: () => true,
    canPlan: async () => true,
    createChild: async (spec) => {
      created.push(spec)
      return `child-${created.length}`
    },
    sendToChild: async (threadId, task, opts) => {
      sent.push({ threadId, task, ...(opts.plan ? { plan: true as const } : {}) })
    },
    steerChild: async (threadId, text) => {
      if (!steerResult) return false
      steered.push({ threadId, text })
      return true
    },
    hasBackgroundWork: (threadId) => backgroundWork.has(threadId),
    parentWakeMode: (threadId) => wakeModes.get(threadId) ?? 'normal',
    saveRunOptions: (itemId, opts) => {
      savedOptions.push({ itemId, options: opts })
    },
    wakeParent: async (threadId, opts) => {
      woken.push({ threadId, ...opts })
      return true
    },
    stopChild: async (threadId) => {
      stopped.push(threadId)
    },
    releaseChild: async (threadId) => {
      released.push(threadId)
    },
    outcome: (_threadId, turnId) => state.outcomes.get(turnId) ?? state.outcome,
    recordOnParent: (parentThreadId, event) => recorded.push({ parentThreadId, event }),
    interruptParent: async () => undefined,
  }

  const broker = new SubagentBroker(store.subagents, host, {
    now: () => clock,
    ...(options.backgroundWorkGraceMs === undefined
      ? {}
      : { backgroundWorkGraceMs: options.backgroundWorkGraceMs }),
    ...(options.backgroundWorkMaxMs === undefined
      ? {}
      : { backgroundWorkMaxMs: options.backgroundWorkMaxMs }),
  })

  return {
    store,
    host,
    broker,
    recorded,
    created,
    sent,
    stopped,
    released,
    woken,
    savedOptions,
    steered,
    backgroundWork,
    wakeModes,
    state,
    setSteerResult: (value: boolean) => {
      steerResult = value
    },
    tick: (ms: number) => {
      clock += ms
    },
  }
}

const caller = { threadId: 'parent' }
const turnStarted = (threadId: string, id: string): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId, status: 'running', createdAt: 1 },
})
const turnCompleted = (
  turnId: string,
  status: 'completed' | 'failed' | 'interrupted' = 'completed',
): DomainEvent => ({
  type: 'turn.completed',
  turnId,
  status,
})

afterEach(() => {
  vi.useRealTimers()
})

describe('S006: plan waiting and wake mode preservation', () => {
  it('holds sub-agent results while a completed plan turn awaits a decision', async () => {
    const f = createFixture()
    // Turn 1 (normal build turn) starts a sub-agent and finishes while it still runs.
    f.broker.parentTurnStarted('parent', { plan: false })
    await f.broker.start(caller, { provider: 'claude-code', task: 'Run checks' })
    await settle()
    f.broker.parentTurnEnded('parent', 'completed', { plan: false })

    // Turn 2 switches to Plan and finishes with a plan waiting for Build it / Revise.
    f.broker.parentTurnStarted('parent', { plan: true })
    f.broker.parentTurnEnded('parent', 'completed', { plan: true })

    // The earlier non-plan sub-agent finishes: must NOT auto-wake the chat.
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    expect(f.woken).toEqual([])
    expect(f.broker.unreadResults('parent')?.itemIds).toHaveLength(1)

    // Once the user chooses Build, results are read and a later build sub-agent wakes normally.
    f.broker.markRead(f.broker.unreadResults('parent')!.itemIds)
    f.broker.parentTurnStarted('parent', { plan: false })
    f.state.parent = { ...f.state.parent, turnId: 'turn-3', planning: false }
    await f.broker.start(caller, { provider: 'claude-code', task: 'Build step' })
    await settle()
    f.broker.parentTurnEnded('parent', 'completed', { plan: false })
    f.broker.childEvent('child-2', turnStarted('child-2', 'c2'))
    f.broker.childEvent('child-2', turnCompleted('c2'))
    await settle()

    expect(f.woken).toEqual([{ threadId: 'parent' }])
  })

  it('holds results after reload when host.parentWakeMode reports hold', async () => {
    const store = new Store(':memory:')
    const first = createFixture({ store })
    await first.broker.start(caller, { provider: 'claude-code', task: 'Work' })
    await settle()
    first.broker.dispose()

    // Reloaded broker has no in-memory planWaiting, so it relies on host.parentWakeMode().
    const second = createFixture({ store })
    second.wakeModes.set('parent', 'hold')
    second.broker.continueAfterRestart()
    await settle()
    second.broker.childEvent('child-1', turnStarted('child-1', 'c2'))
    second.broker.childEvent('child-1', turnCompleted('c2'))
    await settle()

    expect(second.woken).toEqual([])
    expect(second.broker.unreadResults('parent')?.itemIds).toHaveLength(1)
  })

  it('wakes in plan mode when host.parentWakeMode reports plan for an earlier non-plan run', async () => {
    const f = createFixture()
    await f.broker.start(caller, { provider: 'claude-code', task: 'Work' })
    await settle()
    f.wakeModes.set('parent', 'plan')

    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    expect(f.woken).toEqual([{ threadId: 'parent', plan: true }])
  })

  it('preserves plan restriction from originating plan run even after a later non-plan turn', async () => {
    const f = createFixture()
    f.state.parent = { ...f.state.parent, planning: true }
    await f.broker.start(caller, { provider: 'claude-code', task: 'Plan research' })
    await settle()

    // A later normal turn runs and completes without messaging the plan sub-agent.
    f.broker.parentTurnStarted('parent', { plan: false })
    f.broker.parentTurnEnded('parent', 'completed', { plan: false })

    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    expect(f.woken).toEqual([{ threadId: 'parent', plan: true }])
  })

  it('still wakes a planning sub-agent child when its own grandchild finishes', async () => {
    const f = createFixture()
    f.state.parent = { ...f.state.parent, planning: true }
    await f.broker.start(caller, { provider: 'claude-code', task: 'Outer plan' })
    await settle()
    await f.broker.start({ threadId: 'child-1' }, { provider: 'claude-code', task: 'Inner plan' })
    await settle()

    // Outer sub-agent ends its turn while grandchild runs; it is a child thread, not a user plan card.
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.broker.childEvent('child-1', turnCompleted('c1'))
    f.broker.parentTurnEnded('child-1', 'completed', { plan: true })
    await settle()

    f.broker.childEvent('child-2', turnStarted('child-2', 'c2'))
    f.broker.childEvent('child-2', turnCompleted('c2'))
    await settle()

    expect(f.woken).toEqual([{ threadId: 'child-1', plan: true }])
  })
})

describe('Failed-turn and stopped-turn wake guard', () => {
  it('does not wake the parent when a background sub-agent finishes after the parent turn failed', async () => {
    const f = createFixture()
    await f.broker.start(caller, { provider: 'claude-code', task: 'Background task' })
    await settle()

    // Parent turn fails while child-1 is still running.
    f.broker.parentTurnEnded('parent', 'failed')
    await settle()
    expect(f.woken).toEqual([])

    // Child finishes later: parent must NOT be woken automatically.
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    expect(f.woken).toEqual([])
    expect(f.broker.unreadResults('parent')?.itemIds).toHaveLength(1)

    // Calling resultsReady directly still respects the failed-turn guard.
    f.broker.resultsReady('parent')
    await settle()
    expect(f.woken).toEqual([])

    // After a new turn starts and completes cleanly, subsequent sub-agents wake normally.
    f.broker.markRead(f.broker.unreadResults('parent')!.itemIds)
    f.broker.parentTurnStarted('parent', { plan: false })
    await f.broker.start(caller, { provider: 'claude-code', task: 'Next task' })
    await settle()
    f.broker.parentTurnEnded('parent', 'completed', { plan: false })
    f.broker.childEvent('child-2', turnStarted('child-2', 'c2'))
    f.broker.childEvent('child-2', turnCompleted('c2'))
    await settle()

    expect(f.woken).toEqual([{ threadId: 'parent' }])
  })

  it('does not wake the parent when a sub-agent finishes after the parent turn was stopped', async () => {
    const f = createFixture()
    await f.broker.start(caller, { provider: 'claude-code', task: 'Background task' })
    await settle()

    f.broker.parentTurnEnded('parent', 'stopped')
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    expect(f.woken).toEqual([])
    expect(f.broker.unreadResults('parent')?.itemIds).toHaveLength(1)
  })
})

describe('S044: Restore dismisses only removed turns sub-agents silently', () => {
  it('stops only removed turns runs and descendants, suppresses rows/wakes, and returns prior deliveredAt', async () => {
    const f = createFixture()
    let finishCheckout!: () => void
    f.host.settleCheckout = () =>
      new Promise((resolve) => {
        finishCheckout = () =>
          resolve({ branch: 'harness/removed', text: 'Saved on harness/removed.' })
      })

    // Turn 1 (kept) starts a1.
    f.state.parent = { ...f.state.parent, turnId: 'turn-1' }
    await f.broker.start(caller, { provider: 'claude-code', task: 'Kept work' })
    await settle()

    // Turn 2 (removed) starts a2 (isolated, still running, with grandchild a2-child),
    // a3 (completed unread), and a4 (completed already read).
    f.state.parent = { ...f.state.parent, turnId: 'turn-2' }
    await f.broker.start(caller, {
      provider: 'claude-code',
      task: 'Removed isolated work',
      checkout: 'own',
    })
    await settle()
    // Grandchild started by a2 (child-2).
    await f.broker.start({ threadId: 'child-2' }, { provider: 'claude-code', task: 'Grandchild' })
    await settle()

    await f.broker.start(caller, { provider: 'claude-code', task: 'Removed finished unread' })
    await settle()
    f.broker.childEvent('child-4', turnStarted('child-4', 'c4'))
    f.broker.childEvent('child-4', turnCompleted('c4'))
    await settle()

    await f.broker.start(caller, { provider: 'claude-code', task: 'Removed finished read' })
    await settle()
    f.broker.childEvent('child-5', turnStarted('child-5', 'c5'))
    f.broker.childEvent('child-5', turnCompleted('c5'))
    await settle()
    const a4Run = f.store.subagents.ofParent('parent').find((r) => r.shortId === 'a4')!
    f.tick(234)
    f.broker.markRead([a4Run.itemId])
    const a4DeliveredBefore = f.store.subagents.get(a4Run.itemId)!.deliveredAt!

    // Pending user follow-up on removed child-4 should also be cleared.
    f.broker.userPrompted('child-4', 'Follow up')

    const parentEventsBefore = f.recorded.filter((e) => e.parentThreadId === 'parent').length
    f.woken.length = 0

    const prior = await f.broker.dismissForRestore('parent', new Set(), new Set(['turn-2']))

    // Stopped child-2 and its grandchild child-3, NOT kept child-1.
    expect(f.stopped).toContain('child-2')
    expect(f.stopped).toContain('child-3')
    expect(f.stopped).not.toContain('child-1')

    // Published zero new events on parent and woke nothing.
    expect(f.recorded.filter((e) => e.parentThreadId === 'parent')).toHaveLength(parentEventsBefore)
    expect(f.woken).toEqual([])

    // Async settleCheckout completing after Restore also publishes nothing on parent.
    finishCheckout()
    await settle()
    expect(f.recorded.filter((e) => e.parentThreadId === 'parent')).toHaveLength(parentEventsBefore)
    expect(f.woken).toEqual([])

    // Removed runs do not appear in unreadResults.
    expect(f.broker.unreadResults('parent')).toBeUndefined()

    // Prior deliveredAt values match pre-restore state for Undo.
    const byShortId = new Map(
      f.store.subagents.ofParent('parent').map((r) => [r.itemId, r.shortId]),
    )
    const priorByShortId = new Map(prior.map((p) => [byShortId.get(p.itemId), p.deliveredAt]))
    expect(priorByShortId.get('a2')).toBeNull()
    expect(priorByShortId.get('a3')).toBeNull()
    expect(priorByShortId.get('a4')).toBe(a4DeliveredBefore)
    expect(priorByShortId.has('a1')).toBe(false)

    // Late turn on removed child-4 does not reopen it (prompted was cleared).
    f.broker.childEvent('child-4', turnStarted('child-4', 'c4-late'))
    expect(f.store.subagents.forThread('child-4')!.state).toBe('completed')

    // Kept run a1 from turn-1 is still running and completes normally.
    expect(f.store.subagents.forThread('child-1')!.state).toBe('running')
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()
    expect(f.store.subagents.forThread('child-1')!.state).toBe('completed')
    expect(f.woken).toEqual([{ threadId: 'parent' }])
  })

  it('shows them as ended in the chat when the Restore failed after all', async () => {
    const f = createFixture()
    await f.broker.start(caller, { provider: 'claude-code', task: 'Work' })
    await settle()
    const prior = await f.broker.dismissForRestore('parent', new Set(), new Set(['turn-1']))
    f.recorded.length = 0

    f.broker.showDismissed(prior.map(({ itemId }) => itemId))
    expect(f.recorded).toMatchObject([
      {
        parentThreadId: 'parent',
        event: { type: 'item.completed', item: { subagent: { state: 'interrupted' } } },
      },
    ])
  })

  it('names a checkout saved late once, and only while the chat still shows the row', async () => {
    const f = createFixture()
    let shown = true
    f.host.showsItem = () => shown
    await f.broker.start(caller, { provider: 'claude-code', task: 'Work', checkout: 'own' })
    await settle()
    await f.broker.stopFor('parent')
    await settle()
    const settled = async (text: string) => {
      f.recorded.length = 0
      f.host.settleCheckout = async () => ({ branch: 'harness/late', text })
      await f.broker.settleLeftCheckout('child-1')
      return f.recorded.length
    }
    expect(await settled('On harness/late.')).toBe(1)
    expect(await settled('On harness/late.')).toBe(0)
    // A Restore took the row out.
    shown = false
    expect(await settled('On harness/late (1 commit).')).toBe(0)
  })

  it('settles pending start approvals silently without writing approval.resolved to parent', async () => {
    const f = createFixture()
    f.state.parent = { ...f.state.parent, turnId: 'turn-2', approval: 'ask' }
    await f.broker.start(caller, { provider: 'claude-code', task: 'Needs approval' })
    await settle()

    const parentEventsBefore = f.recorded.filter((e) => e.parentThreadId === 'parent').length
    await f.broker.dismissForRestore('parent', new Set(), new Set(['turn-2']))

    expect(f.recorded.filter((e) => e.parentThreadId === 'parent')).toHaveLength(parentEventsBefore)
    expect(f.store.subagents.ofParent('parent')[0]!.state).toBe('stopped')
    expect(f.store.subagents.ofParent('parent')[0]!.deliveredAt).toBeDefined()
  })
})

describe('S059: child session with background work holds until follow-up turn', () => {
  it('holds while hasBackgroundWork is true and finishes with the follow-up turn report and checkout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = createFixture({ backgroundWorkGraceMs: 5_000, backgroundWorkMaxMs: 60_000 })
    let settledCheckouts = 0
    f.host.settleCheckout = async () => {
      settledCheckouts += 1
      return { branch: 'harness/bg', text: 'On harness/bg (1 commit).' }
    }

    await f.broker.start(caller, {
      provider: 'claude-code',
      task: 'Run the test suite and report',
      checkout: 'own',
    })
    await settle()

    // Turn 1 starts a background command and ends saying it will report later.
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.backgroundWork.add('child-1')
    f.broker.childBackgroundWorkChanged('child-1', true)
    f.state.outcomes.set('c1', {
      answer: 'I will report when it is done.',
      changedPaths: ['src/first.ts'],
    })
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    // Still running, held, checkout NOT settled, parent NOT woken!
    expect(f.store.subagents.forThread('child-1')!.state).toBe('running')
    expect(f.broker.isHoldingChild('child-1')).toBe(true)
    expect(settledCheckouts).toBe(0)
    expect(f.woken).toEqual([])

    // Background command ends -> task list clears BEFORE Claude emits Turn 2.
    f.backgroundWork.delete('child-1')
    f.broker.childBackgroundWorkChanged('child-1', false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(f.store.subagents.forThread('child-1')!.state).toBe('running')
    expect(settledCheckouts).toBe(0)

    // Claude starts Turn 2 by itself and reports the real result.
    f.broker.childEvent('child-1', turnStarted('child-1', 'c2'))
    expect(f.broker.isHoldingChild('child-1')).toBe(false)
    f.state.outcomes.set('c2', {
      answer: 'All 42 tests passed.',
      changedPaths: ['src/second.ts'],
    })
    f.broker.childEvent('child-1', turnCompleted('c2'))
    // One tick for async settleCheckout, one setImmediate tick for #resultsReady -> wakeParent.
    await settle()
    await settle()

    expect(f.store.subagents.forThread('child-1')).toMatchObject({
      state: 'completed',
      result: 'All 42 tests passed.',
    })
    expect(settledCheckouts).toBe(1)
    expect(f.woken).toEqual([{ threadId: 'parent' }])
    const unread = f.broker.unreadResults('parent')!
    expect(unread.text).toContain('All 42 tests passed.')
    expect(unread.text).toContain('src/first.ts, src/second.ts')
    expect(unread.text).toContain('On harness/bg (1 commit).')
  })

  it('holds for the follow-up turn even when background task list cleared before Turn 1 result', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = createFixture({ backgroundWorkGraceMs: 5_000, backgroundWorkMaxMs: 60_000 })

    await f.broker.start(caller, { provider: 'claude-code', task: 'Delegate and report' })
    await settle()

    // Matches subagent-claude-2.1.296.jsonl: background task starts AND clears before Turn 1 result!
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.backgroundWork.add('child-1')
    f.broker.childBackgroundWorkChanged('child-1', true)
    f.backgroundWork.delete('child-1')
    f.broker.childBackgroundWorkChanged('child-1', false)

    f.state.outcomes.set('c1', {
      answer: 'The background notes-reading agent is still running.',
      changedPaths: [],
    })
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    // Held during grace window even though hasBackgroundWork() was already false at turn.completed!
    expect(f.store.subagents.forThread('child-1')!.state).toBe('running')
    expect(f.woken).toEqual([])

    // Turn 2 arrives shortly after and gives the real answer.
    await vi.advanceTimersByTimeAsync(500)
    f.broker.childEvent('child-1', turnStarted('child-1', 'c2'))
    f.state.outcomes.set('c2', {
      answer: 'The background agent finished too.',
      changedPaths: [],
    })
    f.broker.childEvent('child-1', turnCompleted('c2'))
    // One tick for async settleCheckout, one setImmediate tick for #resultsReady -> wakeParent.
    await settle()
    await settle()

    expect(f.store.subagents.forThread('child-1')).toMatchObject({
      state: 'completed',
      result: 'The background agent finished too.',
    })
    expect(f.woken).toEqual([{ threadId: 'parent' }])
  })

  it('falls back to the earlier answer after the grace window if no follow-up turn arrives', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = createFixture({ backgroundWorkGraceMs: 5_000, backgroundWorkMaxMs: 60_000 })

    await f.broker.start(caller, { provider: 'claude-code', task: 'Run job' })
    await settle()
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.backgroundWork.add('child-1')
    f.broker.childBackgroundWorkChanged('child-1', true)
    f.state.outcomes.set('c1', { answer: 'Started background job.', changedPaths: [] })
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    f.backgroundWork.delete('child-1')
    f.broker.childBackgroundWorkChanged('child-1', false)
    f.tick(5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    await settle()

    expect(f.store.subagents.forThread('child-1')).toMatchObject({
      state: 'completed',
      result: 'Started background job.',
    })
    expect(f.woken).toEqual([{ threadId: 'parent' }])
  })

  it('bounds long-lived background work such as a dev server with backgroundWorkMaxMs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = createFixture({ backgroundWorkGraceMs: 5_000, backgroundWorkMaxMs: 30_000 })

    await f.broker.start(caller, { provider: 'claude-code', task: 'Start dev server' })
    await settle()
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.backgroundWork.add('child-1')
    f.broker.childBackgroundWorkChanged('child-1', true)
    f.state.outcomes.set('c1', { answer: 'Dev server running on port 3000.', changedPaths: [] })
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    expect(f.store.subagents.forThread('child-1')!.state).toBe('running')
    f.tick(30_000)
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()

    expect(f.store.subagents.forThread('child-1')).toMatchObject({
      state: 'completed',
      result: 'Dev server running on port 3000.',
    })
    expect(f.woken).toEqual([{ threadId: 'parent' }])
  })

  it('finishes immediately when the child runtime ends while held for background work', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = createFixture({ backgroundWorkGraceMs: 5_000, backgroundWorkMaxMs: 60_000 })

    await f.broker.start(caller, { provider: 'claude-code', task: 'Run job' })
    await settle()
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.backgroundWork.add('child-1')
    f.broker.childBackgroundWorkChanged('child-1', true)
    f.state.outcomes.set('c1', { answer: 'Started.', changedPaths: [] })
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    f.backgroundWork.delete('child-1')
    f.broker.childBackgroundWorkChanged('child-1', false, { ended: true })
    await settle()

    expect(f.store.subagents.forThread('child-1')).toMatchObject({
      state: 'completed',
      result: 'Started.',
    })
  })
})

describe('S060 and plan-mode steering guard', () => {
  it('clears plan mode when a Build turn messages a finished plan sub-agent and wakes in build mode', async () => {
    const f = createFixture()
    f.state.parent = { ...f.state.parent, planning: true }
    await f.broker.start(caller, {
      provider: 'claude-code',
      effort: 'high',
      task: 'Draft plan for part 1',
    })
    await settle()
    expect(f.sent[0]).toEqual({ threadId: 'child-1', task: 'Draft plan for part 1', plan: true })
    // How deeply it was told to think is said with its row.
    expect(f.broker.list('parent')[0]!.subagent.effort).toBe('high')

    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()
    f.broker.markRead(f.broker.unreadResults('parent')!.itemIds)
    f.woken.length = 0

    // User approves plan -> Build turn messages the same sub-agent to implement.
    f.state.parent = { ...f.state.parent, turnId: 'turn-2', planning: false }
    f.broker.parentTurnStarted('parent', { plan: false })
    await f.broker.message(caller, { agent_id: 'a1', message: 'Now implement part 1' })
    await settle()

    // Plan flag cleared (keeping other options like effort), and sent WITHOUT plan: true!
    expect(f.savedOptions).toEqual([
      { itemId: f.store.subagents.forThread('child-1')!.itemId, options: { effort: 'high' } },
    ])
    expect(f.sent[1]).toEqual({ threadId: 'child-1', task: 'Now implement part 1' })

    f.broker.parentTurnEnded('parent', 'completed', { plan: false })
    f.broker.childEvent('child-1', turnStarted('child-1', 'c2'))
    f.broker.childEvent('child-1', turnCompleted('c2'))
    // One tick for async settleCheckout, one setImmediate tick for #resultsReady -> wakeParent.
    await settle()
    await settle()

    // Parent wakes in Build mode (no plan: true)!
    expect(f.woken).toEqual([{ threadId: 'parent' }])

    // Now that a1 transitioned to build mode, a later Plan turn cannot message it.
    f.state.parent = { ...f.state.parent, turnId: 'turn-3', planning: true }
    await expect(
      f.broker.message(caller, { agent_id: 'a1', message: 'Plan something else' }),
    ).rejects.toThrow('This turn only plans')
  })

  it('never steers a live plan sub-agent from a Build turn; queues and switches mode for its next turn', async () => {
    const f = createFixture()
    f.setSteerResult(true)
    f.state.parent = { ...f.state.parent, planning: true }
    await f.broker.start(caller, { provider: 'claude-code', task: 'Plan part 1' })
    await settle()
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))

    // While child-1 is still running its plan turn, a Build turn messages it.
    f.state.parent = { ...f.state.parent, turnId: 'turn-2', planning: false }
    f.broker.parentTurnStarted('parent', { plan: false })
    const res = await f.broker.message(caller, { agent_id: 'a1', message: 'Now implement part 1' })

    expect(res).toMatchObject({ delivered: 'as its next turn, once its current one ends' })
    expect(f.steered).toEqual([])
    expect(f.sent).toHaveLength(1)

    // Once the plan turn finishes, the queued build message runs WITHOUT plan: true.
    f.broker.parentTurnEnded('parent', 'completed', { plan: false })
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()

    expect(f.sent[1]).toEqual({ threadId: 'child-1', task: 'Now implement part 1' })
    expect(f.savedOptions).toHaveLength(1)
    expect(f.savedOptions[0]!.options).toBeUndefined()

    f.broker.childEvent('child-1', turnStarted('child-1', 'c2'))
    f.broker.childEvent('child-1', turnCompleted('c2'))
    // One tick for async settleCheckout, one setImmediate tick for #resultsReady -> wakeParent.
    await settle()
    await settle()

    expect(f.woken).toEqual([{ threadId: 'parent' }])
  })

  it('refuses a planning turn from steering, queueing, or continuing a live building sub-agent', async () => {
    const f = createFixture()
    f.setSteerResult(true)
    // Normal build turn starts a1.
    f.state.parent = { ...f.state.parent, planning: false }
    await f.broker.start(caller, { provider: 'claude-code', task: 'Edit files' })
    await settle()
    f.broker.childEvent('child-1', turnStarted('child-1', 'c1'))

    // Switch parent to Plan mode while a1 is still running.
    f.state.parent = { ...f.state.parent, turnId: 'turn-2', planning: true }
    await expect(
      f.broker.message(caller, { agent_id: 'a1', message: 'What have you changed?' }),
    ).rejects.toThrow('This turn only plans')
    expect(f.steered).toEqual([])

    // Also refused when steering is disabled (would otherwise queue into live.messages).
    f.setSteerResult(false)
    await expect(
      f.broker.message(caller, { agent_id: 'a1', message: 'Report status' }),
    ).rejects.toThrow('This turn only plans')

    // Also refused when a1 is held (waiting on background work or its own sub-agents).
    f.backgroundWork.add('child-1')
    f.broker.childBackgroundWorkChanged('child-1', true)
    f.broker.childEvent('child-1', turnCompleted('c1'))
    await settle()
    expect(f.broker.isHoldingChild('child-1')).toBe(true)

    await expect(
      f.broker.message(caller, { agent_id: 'a1', message: 'Check status' }),
    ).rejects.toThrow('This turn only plans')
    expect(f.sent).toHaveLength(1)
  })
})

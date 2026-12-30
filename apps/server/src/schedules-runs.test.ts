import { describe, expect, it, vi } from 'vitest'
import type { Schedule, ScheduleSetup } from '@harness/contracts'
import type { AppAsk } from './app-asks.js'
import { ScheduleBook, ScheduleRefusedError, type ScheduleHost } from './schedules.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function makeHarness(initialTime = Date.UTC(2026, 5, 1, 8, 59, 0)) {
  let now = initialTime
  let saved: string | undefined
  let nextThread = 1
  const busyThreads = new Set<string>()
  const startByThemselves = new Set<string>()
  const openThreads = new Set<string>()
  const started: Array<{ threadId: string; schedule: Schedule; title: string }> = []
  const continued: Array<{ threadId: string; prompt: string }> = []
  const asks: Array<{
    threadId: string
    reason: string
    withdrawn: boolean
    answer: (allowed: boolean) => void
  }> = []

  const host: ScheduleHost = {
    now: () => now,
    timeZone: () => 'UTC',
    read: () => saved,
    write: (value) => {
      saved = value
    },
    changed: vi.fn(),
    projectMissing: () => undefined,
    atLimit: () => false,
    busy: (threadId) => busyThreads.has(threadId),
    startsByItself: (threadId) => startByThemselves.has(threadId),
    chatOpen: (threadId) => openThreads.has(threadId),
    start: async (schedule, title) => {
      const threadId = `thread-${nextThread++}`
      openThreads.add(threadId)
      busyThreads.add(threadId)
      started.push({ threadId, schedule, title })
      return threadId
    },
    goOn: async (threadId, prompt) => {
      if (!openThreads.has(threadId)) throw new Error('Chat is closed or deleted')
      busyThreads.add(threadId)
      continued.push({ threadId, prompt })
    },
    ask: (threadId, reason): AppAsk => {
      const d = deferred<boolean>()
      const record = {
        threadId,
        reason,
        withdrawn: false,
        answer: (allowed: boolean) => d.resolve(allowed),
      }
      asks.push(record)
      return {
        answered: d.promise,
        withdraw: () => {
          record.withdrawn = true
        },
      }
    },
  }

  const book = new ScheduleBook(host)
  return {
    book,
    host,
    busyThreads,
    startByThemselves,
    openThreads,
    started,
    continued,
    asks,
    get saved() {
      return saved
    },
    set saved(value: string | undefined) {
      saved = value
    },
    setNow(t: number) {
      now = t
    },
    advance(ms: number) {
      now += ms
    },
  }
}

const DAILY_STEPPED: ScheduleSetup = {
  name: 'Nightly review',
  projectPath: '/tmp/project',
  provider: 'claude-code',
  approval: 'auto',
  prompt: 'Review changes',
  rule: { kind: 'daily', time: '09:00' },
  steps: [{ name: 'Fix', prompt: 'Fix what you found' }],
}

describe('S061: closing or deleting a scheduled run chat unblocks the schedule', () => {
  it('stops the run on chatGone(deleted) so runNow and due runs proceed', async () => {
    const h = makeHarness()
    const created = h.book.save({ setup: DAILY_STEPPED })

    const firstThread = await h.book.runNow(created.id)
    expect(h.book.list()[0]?.progress).toMatchObject({
      step: 1,
      of: 2,
      state: 'running',
      threadId: firstThread,
    })

    // Deleting the chat closes the runtime without emitting turn.completed.
    h.openThreads.delete(firstThread)
    h.busyThreads.delete(firstThread)
    h.book.chatGone(firstThread, 'deleted')

    expect(h.book.list()[0]?.progress).toMatchObject({
      step: 1,
      of: 2,
      state: 'stopped',
      threadId: firstThread,
    })
    expect(h.book.list()[0]?.progress?.detail).toContain('deleted')

    // Immediate Run now succeeds on a new chat.
    const secondThread = await h.book.runNow(created.id)
    expect(secondThread).not.toBe(firstThread)
    expect(h.book.list()[0]?.progress).toMatchObject({
      step: 1,
      of: 2,
      state: 'running',
      threadId: secondThread,
    })
  })

  it('reaps a closed or deleted chat during check(), webhook(), and runNow() even without chatGone', async () => {
    const h = makeHarness()
    const created = h.book.save({
      setup: {
        ...DAILY_STEPPED,
        rule: { kind: 'webhook' },
      },
    })
    const hookPath = h.book.webhookPath(created.id)
    const secret = hookPath.split('/').pop()!

    const firstThread = await h.book.runNow(created.id)
    // Simulate thread closed without chatGone notification.
    h.openThreads.delete(firstThread)
    h.busyThreads.delete(firstThread)

    // Webhook should reap the closed chat's run and accept the new run instead of returning 'running'.
    const outcome = h.book.webhook(created.id, secret, 'payload')
    expect(outcome).toBe('started')
  })

  it('withdraws a pending step ask when its chat is deleted or closed', async () => {
    const h = makeHarness()
    const created = h.book.save({
      setup: {
        ...DAILY_STEPPED,
        steps: [{ name: 'Fix', prompt: 'Fix what you found', ask: true }],
      },
    })

    const firstThread = await h.book.runNow(created.id)
    h.busyThreads.delete(firstThread)
    h.book.chatEnded(firstThread, { status: 'completed', answer: 'Found 2 issues' })

    expect(h.book.list()[0]?.progress?.state).toBe('asking')
    expect(h.asks).toHaveLength(1)
    expect(h.asks[0]?.withdrawn).toBe(false)

    h.openThreads.delete(firstThread)
    h.book.chatGone(firstThread, 'closed')

    expect(h.asks[0]?.withdrawn).toBe(true)
    expect(h.book.list()[0]?.progress?.state).toBe('stopped')
    expect(() => h.book.continueRun(created.id)).toThrow(ScheduleRefusedError)
  })

  it('stops runs whose chat is missing or closed on restart recovery instead of calling goOn or ask', async () => {
    const h = makeHarness()
    const created = h.book.save({ setup: DAILY_STEPPED })
    const firstThread = await h.book.runNow(created.id)
    const snapshot = h.saved
    expect(snapshot).toBeDefined()

    // Simulate app restart after firstThread was deleted.
    const h2 = makeHarness(Date.UTC(2026, 5, 1, 8, 59, 30))
    h2.saved = snapshot
    const recovered = new ScheduleBook(h2.host)
    await recovered.check()

    expect(h2.continued).toHaveLength(0)
    expect(h2.asks).toHaveLength(0)
    expect(recovered.list()[0]?.progress).toMatchObject({
      step: 1,
      of: 2,
      state: 'stopped',
      threadId: firstThread,
    })

    // Next scheduled time runs cleanly.
    h2.setNow(Date.UTC(2026, 5, 1, 9, 0, 5))
    await recovered.check()
    expect(h2.started).toHaveLength(1)
  })
})

describe('S062: stepped schedules wait for background agents and their follow-up turn', () => {
  it('waits while busy() reports background agents and passes the follow-up turn answer to step 2', async () => {
    const h = makeHarness()
    const created = h.book.save({
      setup: {
        ...DAILY_STEPPED,
        steps: [{ name: 'Fix', prompt: 'Fix what you found', provider: 'codex' }],
      },
    })

    const thread1 = await h.book.runNow(created.id)

    // Turn 1 ends ("three agents are reviewing"), but native background agents keep busy() true.
    h.book.chatEnded(thread1, {
      status: 'completed',
      answer: 'Three agents are reviewing, I will report.',
    })
    await Promise.resolve()

    // Step 2 must NOT start yet, and another due run must be blocked.
    expect(h.started).toHaveLength(1)
    expect(h.book.list()[0]?.progress).toMatchObject({ step: 1, of: 2, state: 'running' })
    await expect(h.book.runNow(created.id)).rejects.toThrow(ScheduleRefusedError)

    // Even a periodic check while background agents (or pending follow-up) keep busy() true does not advance.
    await h.book.check()
    expect(h.started).toHaveLength(1)

    // Background agents finish and Claude completes its follow-up turn with the actual findings.
    h.busyThreads.delete(thread1)
    h.book.chatEnded(thread1, {
      status: 'completed',
      answer: 'All 3 review agents finished: bug A in foo.ts, bug B in bar.ts.',
    })
    await new Promise((r) => setTimeout(r, 10))

    // Step 2 starts now on the second provider and receives the follow-up answer, not the interim text.
    expect(h.started).toHaveLength(2)
    expect(h.started[1]?.schedule.provider).toBe('codex')
    expect(h.started[1]?.schedule.prompt).toContain('bug A in foo.ts')
    expect(h.started[1]?.schedule.prompt).not.toContain('Three agents are reviewing')
  })
})

describe('the run of a schedule without steps', () => {
  const ALONE: ScheduleSetup = { ...DAILY_STEPPED, steps: undefined }

  it('is over once nothing of it works any more, and stays so', async () => {
    const h = makeHarness()
    const { id } = h.book.save({ setup: ALONE })
    const chat = await h.book.runNow(id)
    const last = () => h.book.list()[0]!.lastRun
    expect(last()).not.toHaveProperty('over')
    expect(h.book.follows(chat)).toBe(true)
    // A helper of its works on after the turn.
    h.book.chatEnded(chat, { status: 'completed' })
    expect(last()).not.toHaveProperty('over')
    h.busyThreads.delete(chat)
    await h.book.check()
    expect(last()).toMatchObject({ outcome: 'started', threadId: chat, over: true })
    // What the person asks there later is not the schedule's.
    expect(h.book.follows(chat)).toBe(false)
    const again = await h.book.runNow(id)
    expect(last()).toMatchObject({ threadId: again })
    expect(last()).not.toHaveProperty('over')
  })

  it('is not over while a command it left will start its agent again', async () => {
    const h = makeHarness()
    const { id } = h.book.save({ setup: { ...ALONE, rule: { kind: 'webhook' } } })
    const chat = await h.book.runNow(id)
    const last = () => h.book.list()[0]!.lastRun
    h.busyThreads.delete(chat)
    h.startByThemselves.add(chat)
    h.book.chatEnded(chat, { status: 'completed' })
    // The command ended: its agent works again, and may ask for Allow.
    h.startByThemselves.delete(chat)
    h.busyThreads.add(chat)
    await h.book.check()
    expect(last()).toMatchObject({ outcome: 'started', threadId: chat })
    expect(last()).not.toHaveProperty('over')
    h.busyThreads.delete(chat)
    h.book.chatEnded(chat, { status: 'completed' })
    expect(last()).toHaveProperty('over', true)
  })

  it('is over soon after what it left running ended without another turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const h = makeHarness()
      h.book.start(0)
      const { id } = h.book.save({ setup: { ...ALONE, rule: { kind: 'webhook' } } })
      const chat = await h.book.runNow(id)
      const over = () => 'over' in h.book.list()[0]!.lastRun!
      h.busyThreads.delete(chat)
      h.startByThemselves.add(chat)
      h.book.chatEnded(chat, { status: 'completed' })
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(over()).toBe(false)
      // The turn that follows its end may be a moment away, so the first look does not count.
      h.startByThemselves.delete(chat)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(over()).toBe(false)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(over()).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('is over when its chat is archived while what it left still runs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const h = makeHarness()
      h.book.start(0)
      const { id } = h.book.save({ setup: { ...ALONE, rule: { kind: 'webhook' } } })
      const over = () => 'over' in h.book.list()[0]!.lastRun!
      const chat = await h.book.runNow(id)
      // Archived in the middle of its turn: the end of that turn is still to come.
      h.book.chatGone(chat, 'closed')
      expect(over()).toBe(false)
      h.busyThreads.delete(chat)
      h.startByThemselves.add(chat)
      h.book.chatEnded(chat, { status: 'completed' })
      expect(over()).toBe(false)
      h.book.chatGone(chat, 'closed')
      expect(over()).toBe(true)
      expect(h.book.follows(chat)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not keep the next run back for a server it left running', async () => {
    const h = makeHarness()
    const { id } = h.book.save({ setup: ALONE })
    const chat = await h.book.runNow(id)
    h.busyThreads.delete(chat)
    h.startByThemselves.add(chat)
    h.book.chatEnded(chat, { status: 'completed' })
    await expect(h.book.runNow(id)).resolves.not.toBe(chat)
  })

  it.each([
    ['is over once the app closed under it', false],
    ['is not over yet when its chat goes on after the app closed under it', true],
  ])('%s', async (_, goesOn) => {
    const h = makeHarness()
    const { id } = h.book.save({ setup: { ...ALONE, rule: { kind: 'webhook' } } })
    const chat = await h.book.runNow(id)
    h.book.dispose()
    h.busyThreads.delete(chat)
    if (goesOn) h.startByThemselves.add(chat)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const book = new ScheduleBook(h.host)
      book.start(10)
      await vi.advanceTimersByTimeAsync(20)
      expect('over' in book.list()[0]!.lastRun!).toBe(!goesOn)
      expect(book.follows(chat)).toBe(goesOn)
      // One that may yet be refused to go on is looked at again.
      expect(vi.getTimerCount()).toBe(goesOn ? 1 : 0)
      h.startByThemselves.delete(chat)
      book.chatEnded(chat, { status: 'completed' })
      expect(book.list()[0]!.lastRun).toMatchObject({ threadId: chat, over: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('is over with the last step of one that has some', async () => {
    const h = makeHarness()
    const { id } = h.book.save({ setup: DAILY_STEPPED })
    const chat = await h.book.runNow(id)
    h.book.endRun(id)
    expect(h.book.list()[0]!.lastRun).toMatchObject({ threadId: chat, over: true })
  })
})

import {
  COMPUTER_USE_STOP_LABEL,
  type ComputerUseStatus,
  type DomainEvent,
} from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import { AgentToolError } from '../agent-tools-mcp.js'
import {
  COMPUTER_ACTION_WITHDRAWN,
  COMPUTER_ALLOW_ON_DESKTOP_ONLY,
  COMPUTER_APPROVAL_PREFIX,
  COMPUTER_INDICATOR_REFUSED,
  COMPUTER_STOP_KEY_TAKEN,
  ComputerUseAllowRefusedError,
  ComputerUseBroker,
  type ComputerUseHost,
} from './broker.js'
import { ComputerDriverError, type ComputerDriver } from './driver.js'
import { DesktopIndicator, type ComputerUseIndicator, type IndicatorNotice } from './indicator.js'

/** A driver that records what it was asked and touches nothing. */
function fakeDriver(overrides: Partial<ComputerDriver> = {}) {
  const calls: unknown[][] = []
  const driver: ComputerDriver = {
    screen: vi.fn(async () => ({ width: 1920, height: 1080 })),
    screenshot: vi.fn(async (picture) => {
      calls.push(['screenshot', picture])
      return { png: 'iVBORw0KGgo=', screen: { width: 1920, height: 1080 } }
    }),
    click: vi.fn(async (at, button, count) => {
      calls.push(['click', at, button, count])
    }),
    type: vi.fn(async (text) => {
      calls.push(['type', text])
    }),
    key: vi.fn(async (combo) => {
      calls.push(['key', combo])
    }),
    scroll: vi.fn(async (at, dx, dy) => {
      calls.push(['scroll', at, dx, dy])
    }),
    close: vi.fn(),
    ...overrides,
  }
  return { driver, calls }
}

/** The lines the broker put on chats for the user: error items, with their turn and words. */
function stopKeyLines(events: Array<{ threadId: string; event: DomainEvent }>) {
  return events.flatMap(({ threadId, event }) =>
    event.type === 'item.completed' && event.item.type === 'error'
      ? [{ threadId, turnId: event.item.turnId, text: event.item.text }]
      : [],
  )
}

/** The desktop's side of the indicator: answers every notice at once, as shown. */
function confirmingIndicator() {
  const notices: IndicatorNotice[] = []
  const indicator: DesktopIndicator = new DesktopIndicator((notice) => {
    notices.push(notice)
    queueMicrotask(() => indicator.confirm(notice.seq, true))
  })
  return { indicator, notices }
}

function setup(
  options: {
    enabled?: boolean
    driver?: ComputerDriver | null
    indicator?: ComputerUseIndicator | null
  } = {},
) {
  const events: Array<{ threadId: string; event: DomainEvent }> = []
  const statuses: ComputerUseStatus[] = []
  const turns = new Map<string, string>([
    ['chat-a', 'turn-1'],
    ['chat-b', 'turn-9'],
  ])
  let enabled = options.enabled ?? true
  const host: ComputerUseHost = {
    turnOf: (threadId) => {
      const turn = turns.get(threadId)
      if (!turn) throw new AgentToolError('Computer use works from a running turn.')
      return turn
    },
    record: (threadId, event) => events.push({ threadId, event }),
    interrupt: vi.fn(async () => {}),
    enabled: () => enabled,
    setEnabled: (value) => {
      enabled = value
    },
    changed: (status) => statuses.push(status),
  }
  const fake = fakeDriver()
  const driver = options.driver === null ? undefined : (options.driver ?? fake.driver)
  const confirming = confirmingIndicator()
  const indicator =
    options.indicator === null ? undefined : (options.indicator ?? confirming.indicator)
  const broker = new ComputerUseBroker(host, driver, {
    now: () => 1_000,
    askWaitMs: 200,
    ...(indicator ? { indicator } : {}),
  })
  const signal = new AbortController().signal
  const asks = () =>
    events.flatMap(({ threadId, event }) =>
      event.type === 'approval.requested' ? [{ threadId, ...event.request }] : [],
    )
  const resolved = () =>
    events.flatMap(({ event }) => (event.type === 'approval.resolved' ? [event.id] : []))
  /** Answers the newest ask as soon as it is on the chat. */
  const answerNext = (decision: 'approve' | 'approve-session' | 'deny' | 'abort') => {
    const seen = asks().length
    const timer = setInterval(() => {
      const ask = asks()[seen]
      if (!ask) return
      clearInterval(timer)
      broker.answer(ask.threadId, ask.id, decision, 'desktop')
    }, 1)
  }
  return {
    broker,
    host,
    events,
    statuses,
    turns,
    asks,
    resolved,
    answerNext,
    signal,
    notices: confirming.notices,
    ...fake,
  }
}

describe('computer use broker', () => {
  it('is not offered, and refuses, until the user turns it on', async () => {
    const { broker, signal, asks } = setup({ enabled: false })
    expect(broker.offered()).toBe(false)
    expect(broker.status()).toEqual({ available: true, enabled: false, controlling: [] })
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow(/Computer use is off/)
    expect(asks()).toEqual([])
    broker.setEnabled(true)
    expect(broker.offered()).toBe(true)
  })

  it('is never offered where there is no driver', async () => {
    const { broker, signal } = setup({ driver: null })
    expect(broker.offered()).toBe(false)
    expect(broker.status().available).toBe(false)
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow(/not available/)
  })

  describe('acts only once the desktop confirmed its pill and stop key', () => {
    it('tells the desktop when the computer comes into use and is free again', async () => {
      const { broker, signal, answerNext, notices, calls } = setup()
      answerNext('approve')
      await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      expect(calls).toHaveLength(1)
      expect(notices).toEqual([{ type: 'harness:computerUseIndicator', seq: 1, using: true }])
      broker.turnEnded('chat-a')
      expect(notices.at(-1)).toEqual({ type: 'harness:computerUseIndicator', seq: 2, using: false })
    })

    it('refuses with a plain error and sends nothing when the desktop does not confirm in time', async () => {
      const notices: IndicatorNotice[] = []
      // A desktop that never answers (a hung main process, or no pill window).
      const silent = new DesktopIndicator((notice) => notices.push(notice), 50)
      const { broker, signal, answerNext, calls, driver } = setup({ indicator: silent })
      answerNext('approve-session')
      await expect(
        broker.run(
          { threadId: 'chat-a' },
          { action: 'click', x: 1, y: 1, button: 'left', clicks: 1 },
          signal,
        ),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(notices).toHaveLength(1)
      expect(calls).toEqual([])
      expect(driver.screen).not.toHaveBeenCalled()
      // A late answer is still the pill for this use: the next action runs.
      silent.confirm(1, true)
      await broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'x' }, signal)
      expect(calls).toEqual([['type', 'x']])
    })

    it('refuses when the desktop says it cannot show the pill', async () => {
      const silent: DesktopIndicator = new DesktopIndicator((notice) =>
        queueMicrotask(() => silent.confirm(notice.seq, false)),
      )
      const { broker, signal, answerNext, calls } = setup({ indicator: silent })
      answerNext('approve')
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'Enter' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(calls).toEqual([])
    })

    it('when the desktop cannot show the pill, the chat stops controlling and the rest of the turn is refused at once', async () => {
      const notices: IndicatorNotice[] = []
      // The stop key is taken: the desktop answers the first notice with "cannot show", and
      // would leave any later wait to time out.
      let refuse = true
      const desktop: DesktopIndicator = new DesktopIndicator((notice) => {
        notices.push(notice)
        if (notice.using && refuse) queueMicrotask(() => desktop.confirm(notice.seq, false))
        if (notice.using && !refuse) queueMicrotask(() => desktop.confirm(notice.seq, true))
      }, 5_000)
      const { broker, signal, answerNext, calls, asks, statuses, turns, events } = setup({
        indicator: desktop,
      })
      const lines = () => stopKeyLines(events)
      answerNext('approve')
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      // The chat tells the user why, in the turn.
      expect(lines()).toEqual([
        { threadId: 'chat-a', turnId: 'turn-1', text: COMPUTER_STOP_KEY_TAKEN },
      ])
      // The chat does not keep saying it uses the computer, and the desktop is told so.
      expect(broker.status().controlling).toEqual([])
      expect(statuses.at(-1)?.controlling).toEqual([])
      expect(notices.map((notice) => [notice.seq, notice.using])).toEqual([
        [1, true],
        [2, false],
      ])
      // Every later action in this turn is refused at once: no new notice, no wait, no ask.
      refuse = false
      const started = Date.now()
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'Enter' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(Date.now() - started).toBeLessThan(1_000)
      expect(notices).toHaveLength(2)
      expect(asks()).toHaveLength(1)
      expect(broker.status().controlling).toEqual([])
      expect(calls).toEqual([])
      // Said once per turn, not per refused action.
      expect(lines()).toHaveLength(1)

      // The next turn tries the desktop again.
      broker.turnEnded('chat-a')
      turns.set('chat-a', 'turn-2')
      answerNext('approve')
      await broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'x' }, signal)
      expect(notices.at(-1)).toEqual({ type: 'harness:computerUseIndicator', seq: 3, using: true })
      expect(calls).toEqual([['type', 'x']])
      expect(lines()).toHaveLength(1)
    })

    it('tells the user once in each turn whose stop key the desktop could not take', async () => {
      const desktop: DesktopIndicator = new DesktopIndicator((notice) => {
        if (notice.using) queueMicrotask(() => desktop.confirm(notice.seq, false))
      }, 5_000)
      const { broker, signal, answerNext, calls, turns, events } = setup({ indicator: desktop })
      answerNext('approve-session')
      for (const action of ['screenshot', 'screenshot', 'screenshot'] as const) {
        await expect(broker.run({ threadId: 'chat-a' }, { action }, signal)).rejects.toThrow(
          COMPUTER_INDICATOR_REFUSED,
        )
      }
      broker.turnEnded('chat-a')
      turns.set('chat-a', 'turn-2')
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(stopKeyLines(events)).toEqual([
        { threadId: 'chat-a', turnId: 'turn-1', text: COMPUTER_STOP_KEY_TAKEN },
        { threadId: 'chat-a', turnId: 'turn-2', text: COMPUTER_STOP_KEY_TAKEN },
      ])
      expect(calls).toEqual([])
    })

    it('says nothing about the key when the desktop merely did not answer in time', async () => {
      const silent = new DesktopIndicator(() => {}, 50)
      const { broker, signal, answerNext, events } = setup({ indicator: silent })
      answerNext('approve')
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(stopKeyLines(events)).toEqual([])
    })

    it('names the key with the label the desktop pill uses', () => {
      expect(COMPUTER_STOP_KEY_TAKEN).toBe(
        `${COMPUTER_USE_STOP_LABEL} is in use by another app, so computer use is off for this turn.`,
      )
    })

    it('an action queued behind the refused one is refused after the lock, without a new notice', async () => {
      const notices: IndicatorNotice[] = []
      let typed!: () => void
      const desktop: DesktopIndicator = new DesktopIndicator(
        (notice) => notices.push(notice),
        5_000,
      )
      const held = fakeDriver({
        type: vi.fn(() => new Promise<void>((resolve) => (typed = resolve))),
      })
      const { broker, signal, answerNext, asks } = setup({
        indicator: desktop,
        driver: held.driver,
      })
      answerNext('approve')
      const first = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'x' }, signal)
      await vi.waitFor(() => expect(notices).toHaveLength(1))
      // A second call of the same chat passed its checks and now waits for the lock.
      const second = broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'Enter' }, signal)
      await new Promise((resolve) => setTimeout(resolve, 20))
      desktop.confirm(1, false)
      await expect(first).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      await expect(second).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(notices.map((notice) => [notice.seq, notice.using])).toEqual([
        [1, true],
        [2, false],
      ])
      expect(broker.status().controlling).toEqual([])
      expect(asks()).toHaveLength(1)
      expect(typed).toBeUndefined()
      expect(held.calls).toEqual([])
    })

    it('a refusal that comes after the wait ran out still ends control at the next action', async () => {
      const notices: IndicatorNotice[] = []
      const late = new DesktopIndicator((notice) => notices.push(notice), 50)
      const { broker, signal, answerNext, calls } = setup({ indicator: late })
      answerNext('approve')
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      // No answer yet: as before, the chat keeps control and a late "shown" would still count.
      expect(broker.status().controlling).toHaveLength(1)
      late.confirm(1, false)
      const started = Date.now()
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'Enter' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(Date.now() - started).toBeLessThan(1_000)
      expect(broker.status().controlling).toEqual([])
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'x' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(notices.map((notice) => [notice.seq, notice.using])).toEqual([
        [1, true],
        [2, false],
      ])
      expect(calls).toEqual([])
    })

    it('after a refusal another chat may take over, and the desktop is asked again for it', async () => {
      const notices: IndicatorNotice[] = []
      let keyFree = false
      const desktop: DesktopIndicator = new DesktopIndicator((notice) => {
        notices.push(notice)
        if (notice.using) queueMicrotask(() => desktop.confirm(notice.seq, keyFree))
      }, 5_000)
      const { broker, signal, answerNext, calls } = setup({ indicator: desktop })
      answerNext('approve')
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      keyFree = true
      answerNext('approve')
      await broker.run({ threadId: 'chat-b' }, { action: 'type', text: 'b' }, signal)
      expect(notices.at(-1)).toEqual({ type: 'harness:computerUseIndicator', seq: 3, using: true })
      expect(broker.status().controlling).toEqual([{ threadId: 'chat-b', since: 1_000 }])
      expect(calls).toEqual([['type', 'b']])
      // Chat A stays refused for its turn, and chat B now controls the computer anyway.
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
      ).rejects.toThrow(AgentToolError)
      expect(calls).toEqual([['type', 'b']])
    })

    it('a refusal that coincides with the call ending still gives control back', async () => {
      const notices: IndicatorNotice[] = []
      const desktop = new DesktopIndicator((notice) => notices.push(notice), 5_000)
      const { broker, answerNext, calls, statuses } = setup({ indicator: desktop })
      answerNext('approve')
      const call = new AbortController()
      const typing = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'x' }, call.signal)
      await vi.waitFor(() => expect(notices).toHaveLength(1))
      // The desktop's "cannot show" and the engine's hang-up land together.
      desktop.confirm(1, false)
      call.abort()
      // The agent reads the refusal, which holds for the rest of its turn.
      await expect(typing).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(broker.status().controlling).toEqual([])
      expect(statuses.at(-1)?.controlling).toEqual([])
      expect(notices.at(-1)).toEqual({ type: 'harness:computerUseIndicator', seq: 2, using: false })
      expect(calls).toEqual([])
    })

    it('a refusal that coincides with input from elsewhere still gives control back', async () => {
      const notices: IndicatorNotice[] = []
      const desktop = new DesktopIndicator((notice) => notices.push(notice), 5_000)
      const { broker, signal, answerNext, calls } = setup({ indicator: desktop })
      answerNext('approve-session')
      const typing = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'x' }, signal)
      await vi.waitFor(() => expect(notices).toHaveLength(1))
      desktop.confirm(1, false)
      broker.withdraw('chat-a')
      await expect(typing).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(broker.status().controlling).toEqual([])
      expect(notices.at(-1)).toEqual({ type: 'harness:computerUseIndicator', seq: 2, using: false })
      expect(calls).toEqual([])
    })

    it('refuses every action where there is no indicator at all', async () => {
      const { broker, signal, answerNext, calls } = setup({ indicator: null })
      answerNext('approve')
      await expect(
        broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
      ).rejects.toThrow(COMPUTER_INDICATOR_REFUSED)
      expect(calls).toEqual([])
    })

    it('a Stop while it waits for the desktop ends the action, and nothing is sent', async () => {
      const silent = new DesktopIndicator(() => {}, 5_000)
      const { broker, signal, answerNext, calls } = setup({ indicator: silent })
      answerNext('approve')
      const typing = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'x' }, signal)
      await vi.waitFor(() => expect(broker.status().controlling).toHaveLength(1))
      broker.stop()
      await expect(typing).rejects.toThrow(/stopped computer use/)
      expect(calls).toEqual([])
    })
  })

  it('asks before the first action, whatever the access level, and acts once allowed', async () => {
    const { broker, signal, asks, resolved, answerNext, calls, statuses } = setup()
    answerNext('approve')
    const answer = await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    expect(asks()).toEqual([
      expect.objectContaining({
        threadId: 'chat-a',
        kind: 'permissions',
        reason: expect.stringMatching(/^Control this computer/),
        id: expect.stringMatching(new RegExp(`^${COMPUTER_APPROVAL_PREFIX}`)),
      }),
    ])
    expect(resolved()).toEqual([asks()[0]!.id])
    expect(answer.png).toBe('iVBORw0KGgo=')
    expect(JSON.parse(answer.text)).toEqual({
      width: 1280,
      height: 720,
      screen: { width: 1920, height: 1080 },
    })
    expect(calls).toEqual([['screenshot', { width: 1280, height: 720 }]])
    // The chat now controls the computer, and every window heard so.
    expect(statuses.at(-1)?.controlling).toEqual([{ threadId: 'chat-a', since: 1_000 }])

    // "Allow" holds for the rest of the turn: no second question.
    await broker.run(
      { threadId: 'chat-a' },
      { action: 'click', x: 640, y: 360, button: 'left', clicks: 2 },
      signal,
    )
    expect(asks()).toHaveLength(1)
    expect(calls.at(-1)).toEqual(['click', { x: 960, y: 540 }, 'left', 2])
  })

  it('asks again in the next turn after "Allow", but not after "Always this session"', async () => {
    const { broker, signal, asks, answerNext, turns } = setup()
    answerNext('approve')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    broker.turnEnded('chat-a')
    turns.set('chat-a', 'turn-2')
    answerNext('approve-session')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    expect(asks()).toHaveLength(2)
    broker.turnEnded('chat-a')
    turns.set('chat-a', 'turn-3')
    await broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'hi' }, signal)
    expect(asks()).toHaveLength(2)
  })

  it('tells the agent the user said no, and does not ask again in that turn', async () => {
    const { broker, signal, asks, answerNext, calls } = setup()
    answerNext('deny')
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow(/did not allow computer use/)
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow(/did not allow computer use/)
    expect(asks()).toHaveLength(1)
    expect(calls).toEqual([])
  })

  it('stops the turn when the user answers "Stop the turn"', async () => {
    const { broker, signal, answerNext, host } = setup()
    answerNext('abort')
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow(AgentToolError)
    expect(host.interrupt).toHaveBeenCalledWith('chat-a')
  })

  it('keeps one ask open across calls while the user has not answered', async () => {
    const { broker, signal, asks } = setup()
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow(/has not answered yet/)
    const pending = broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    expect(asks()).toHaveLength(1)
    expect(broker.answer('chat-a', asks()[0]!.id, 'approve', 'desktop')).toBe(true)
    await expect(pending).resolves.toMatchObject({ png: 'iVBORw0KGgo=' })
  })

  it('leaves approvals that are not its own to the agent, and keeps late answers to its own', () => {
    const { broker } = setup()
    expect(broker.answer('chat-a', 'codex-approval-1', 'approve', 'desktop')).toBe(false)
    expect(broker.answer('chat-a', `${COMPUTER_APPROVAL_PREFIX}gone`, 'approve', 'desktop')).toBe(
      true,
    )
  })

  describe('only the computer can allow it', () => {
    it('refuses "Allow" and "Always" from a phone, keeps the ask open and does not act', async () => {
      const { broker, signal, asks, resolved, calls } = setup()
      const shot = broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      await vi.waitFor(() => expect(asks()).toHaveLength(1))
      const ask = asks()[0]!
      for (const decision of ['approve', 'approve-session'] as const) {
        expect(() => broker.answer('chat-a', ask.id, decision, 'phone')).toThrow(
          ComputerUseAllowRefusedError,
        )
      }
      expect(() => broker.answer('chat-a', ask.id, 'approve', 'phone')).toThrow(
        COMPUTER_ALLOW_ON_DESKTOP_ONLY,
      )
      // Still open for the person at the computer, and nothing ran.
      expect(resolved()).toEqual([])
      expect(calls).toEqual([])
      // An ask that already ended, or a guessed id, cannot be allowed from a phone either.
      expect(() =>
        broker.answer('chat-a', `${COMPUTER_APPROVAL_PREFIX}gone`, 'approve-session', 'phone'),
      ).toThrow(ComputerUseAllowRefusedError)

      expect(broker.answer('chat-a', ask.id, 'approve', 'desktop')).toBe(true)
      await expect(shot).resolves.toMatchObject({ png: 'iVBORw0KGgo=' })
      expect(calls).toEqual([['screenshot', { width: 1280, height: 720 }]])
    })

    it('a call that only a phone answered with "Allow" runs out without acting', async () => {
      const { broker, signal, asks, calls } = setup()
      const shot = broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      await vi.waitFor(() => expect(asks()).toHaveLength(1))
      expect(() => broker.answer('chat-a', asks()[0]!.id, 'approve', 'phone')).toThrow()
      await expect(shot).rejects.toThrow(/has not answered yet/)
      expect(calls).toEqual([])
    })

    it('lets a phone say no or stop the turn', async () => {
      const { broker, host, signal, asks, resolved, calls } = setup()
      const first = broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      await vi.waitFor(() => expect(asks()).toHaveLength(1))
      expect(broker.answer('chat-a', asks()[0]!.id, 'deny', 'phone')).toBe(true)
      await expect(first).rejects.toThrow(/did not allow/)
      expect(resolved()).toEqual([asks()[0]!.id])

      const second = broker.run({ threadId: 'chat-b' }, { action: 'screenshot' }, signal)
      await vi.waitFor(() => expect(asks()).toHaveLength(2))
      expect(broker.answer('chat-b', asks()[1]!.id, 'abort', 'phone')).toBe(true)
      await expect(second).rejects.toThrow(/did not allow/)
      expect(host.interrupt).toHaveBeenCalledWith('chat-b')
      expect(calls).toEqual([])
    })

    it('does not carry "Always" from the computer over to what a phone asked for', async () => {
      const { broker, signal, asks, answerNext, calls } = setup()
      answerNext('approve-session')
      await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      await broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'Enter' }, signal)
      expect(asks()).toHaveLength(1)
      expect(calls).toHaveLength(2)

      // The phone sends the chat a message: its next action asks again.
      broker.withdraw('chat-a')
      const typed = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'hi' }, signal)
      await vi.waitFor(() => expect(asks()).toHaveLength(2))
      expect(() => broker.answer('chat-a', asks()[1]!.id, 'approve-session', 'phone')).toThrow(
        ComputerUseAllowRefusedError,
      )
      expect(calls).toHaveLength(2)
      expect(broker.answer('chat-a', asks()[1]!.id, 'approve', 'desktop')).toBe(true)
      await typed
      expect(calls.at(-1)).toEqual(['type', 'hi'])
    })

    it('ends an action already under way when a phone writes to the chat', async () => {
      const slow = fakeDriver({
        type: vi.fn(
          (_text: string, signal: AbortSignal) =>
            new Promise<void>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(new ComputerDriverError('cancelled')))
            }),
        ),
      })
      const { broker, signal, answerNext, asks } = setup({ driver: slow.driver })
      answerNext('approve-session')
      await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      const typing = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'long' }, signal)
      await vi.waitFor(() => expect(slow.driver.type).toHaveBeenCalled())
      broker.withdraw('chat-a')
      // The agent is told what happened, not that the user stopped it.
      await expect(typing).rejects.toThrow(COMPUTER_ACTION_WITHDRAWN)
      // The helper is ended, which is what stops typing already handed to the system.
      expect(slow.driver.close).toHaveBeenCalled()
      // The next action asks again, at the computer.
      const again = broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'Enter' }, signal)
      await vi.waitFor(() => expect(asks()).toHaveLength(2))
      broker.answer('chat-a', asks()[1]!.id, 'approve', 'desktop')
      await expect(again).resolves.toBeDefined()
    })

    it('sends nothing for an action that waited on the pill when a phone wrote to the chat', async () => {
      const notices: IndicatorNotice[] = []
      const silent = new DesktopIndicator((notice) => notices.push(notice), 5_000)
      const { broker, signal, answerNext, calls, driver } = setup({ indicator: silent })
      answerNext('approve-session')
      const clicking = broker.run(
        { threadId: 'chat-a' },
        { action: 'click', x: 1, y: 1, button: 'left', clicks: 1 },
        signal,
      )
      await vi.waitFor(() => expect(notices).toHaveLength(1))
      broker.withdraw('chat-a')
      // The pill comes up after the phone's input: it must not let the old action through.
      silent.confirm(1, true)
      await expect(clicking).rejects.toThrow(COMPUTER_ACTION_WITHDRAWN)
      expect(calls).toEqual([])
      expect(driver.screen).not.toHaveBeenCalled()
    })

    it('sends nothing for an action whose turn changed while it waited on the pill', async () => {
      const notices: IndicatorNotice[] = []
      const silent = new DesktopIndicator((notice) => notices.push(notice), 5_000)
      const { broker, signal, answerNext, calls, driver, turns } = setup({ indicator: silent })
      answerNext('approve-session')
      const clicking = broker.run(
        { threadId: 'chat-a' },
        { action: 'click', x: 1, y: 1, button: 'left', clicks: 1 },
        signal,
      )
      await vi.waitFor(() => expect(notices).toHaveLength(1))
      // A new turn runs before the old one's end reached the broker: nothing aborted the action.
      turns.set('chat-a', 'turn-2')
      silent.confirm(1, true)
      await expect(clicking).rejects.toThrow(/The turn ended/)
      expect(calls).toEqual([])
      expect(driver.screen).not.toHaveBeenCalled()
    })

    it('names no source for the withdrawal, since a phone is only one of the paths to it', () => {
      // The same path runs for a phone's pin, rename, settings or queue edit, a second client on
      // this computer and a queued prompt whose sender is no longer known.
      expect(COMPUTER_ACTION_WITHDRAWN).not.toMatch(/outside this computer|phone|new input/i)
      expect(COMPUTER_ACTION_WITHDRAWN).toMatch(
        /not confirmed to come from the user at this computer/,
      )
      expect(COMPUTER_ACTION_WITHDRAWN).toMatch(/asks the user at this computer first/)
    })

    it('tells a second action that waited behind the withdrawn one about the withdrawal, not a Stop', async () => {
      const slow = fakeDriver({
        type: vi.fn(
          (_text: string, signal: AbortSignal) =>
            new Promise<void>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(new ComputerDriverError('cancelled')))
            }),
        ),
      })
      const { broker, signal, answerNext, asks, host, calls } = setup({ driver: slow.driver })
      answerNext('approve-session')
      await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      const typing = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'long' }, signal)
      await vi.waitFor(() => expect(slow.driver.type).toHaveBeenCalled())
      // Allowed already, so it passes the ask and waits at the lock behind the typing.
      const pressing = broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'Enter' }, signal)
      await new Promise((resolve) => setTimeout(resolve, 5))
      broker.withdraw('chat-a')
      await expect(typing).rejects.toThrow(COMPUTER_ACTION_WITHDRAWN)
      await expect(pressing).rejects.toThrow(COMPUTER_ACTION_WITHDRAWN)
      // Only the wording differs from a Stop: nothing was pressed, nothing asked, no turn stopped.
      expect(calls.filter(([kind]) => kind === 'key')).toEqual([])
      expect(asks()).toHaveLength(1)
      expect(host.interrupt).not.toHaveBeenCalled()
    })

    it('a Stop after the withdrawal is still told as a Stop', async () => {
      let release!: () => void
      const slow = fakeDriver({
        type: vi.fn(
          (_text: string, signal: AbortSignal) =>
            new Promise<void>((resolve, reject) => {
              release = resolve
              signal.addEventListener('abort', () => reject(new ComputerDriverError('cancelled')))
            }),
        ),
      })
      const { broker, signal, answerNext } = setup({ driver: slow.driver })
      answerNext('approve-session')
      await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      const typing = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'long' }, signal)
      await vi.waitFor(() => expect(slow.driver.type).toHaveBeenCalled())
      const pressing = broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'Enter' }, signal)
      await new Promise((resolve) => setTimeout(resolve, 5))
      broker.stop('chat-a')
      release()
      await expect(typing).rejects.toThrow('The user stopped computer use.')
      await expect(pressing).rejects.toThrow('The user stopped computer use.')
    })

    it("another chat's input from elsewhere leaves this chat's action alone", async () => {
      let finish!: () => void
      const slow = fakeDriver({
        type: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))),
      })
      const { broker, signal, answerNext } = setup({ driver: slow.driver })
      answerNext('approve-session')
      await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
      const typing = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'long' }, signal)
      await vi.waitFor(() => expect(slow.driver.type).toHaveBeenCalled())
      broker.withdraw('chat-b')
      expect(slow.driver.close).not.toHaveBeenCalled()
      finish()
      await expect(typing).resolves.toEqual({ text: 'Typed 4 characters.' })
    })
  })

  it('lets one chat control the computer at a time', async () => {
    const { broker, signal, answerNext, asks } = setup()
    answerNext('approve')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    await expect(
      broker.run({ threadId: 'chat-b' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow(/Another chat controls this computer/)
    // Chat B was not even asked.
    expect(asks()).toHaveLength(1)
    broker.turnEnded('chat-a')
    answerNext('approve')
    await expect(
      broker.run({ threadId: 'chat-b' }, { action: 'screenshot' }, signal),
    ).resolves.toBeDefined()
  })

  it('Stop ends the action under way, the permission and the turn', async () => {
    let release!: () => void
    const slow = fakeDriver({
      type: vi.fn(
        (_text: string, signal: AbortSignal) =>
          new Promise<void>((resolve, reject) => {
            release = resolve
            signal.addEventListener('abort', () => reject(new ComputerDriverError('cancelled')))
          }),
      ),
    })
    const { broker, signal, answerNext, host, statuses, asks } = setup({ driver: slow.driver })
    answerNext('approve-session')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    const typing = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'long' }, signal)
    await vi.waitFor(() => expect(release).toBeDefined())
    const status = broker.stop('chat-a')
    await expect(typing).rejects.toThrow(/The user stopped computer use/)
    expect(status.controlling).toEqual([])
    expect(statuses.at(-1)?.controlling).toEqual([])
    expect(host.interrupt).toHaveBeenCalledWith('chat-a')
    // The helper is ended, which is what stops typing already handed to the system.
    expect(slow.driver.close).toHaveBeenCalled()
    // Even "Always this session" is gone: the next action asks again.
    const again = broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    await vi.waitFor(() => expect(asks()).toHaveLength(2))
    broker.answer('chat-a', asks()[1]!.id, 'approve', 'desktop')
    await expect(again).resolves.toBeDefined()
  })

  it('Stop of a chat that holds "Always" stops its running turn before it acts again', async () => {
    const { broker, signal, answerNext, host, turns, asks } = setup()
    answerNext('approve-session')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    broker.turnEnded('chat-a')
    // The next turn runs under "Always" and has not acted yet.
    turns.set('chat-a', 'turn-2')
    expect(broker.status().controlling).toEqual([])
    broker.stop('chat-a')
    expect(host.interrupt).toHaveBeenCalledWith('chat-a')
    // "Always" is gone: an action asks again.
    const again = broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    await vi.waitFor(() => expect(asks()).toHaveLength(2))
    broker.answer('chat-a', asks()[1]!.id, 'deny', 'desktop')
    await expect(again).rejects.toThrow(/did not allow/)
  })

  it('Stop all stops the running turn of every chat that holds "Always"', async () => {
    const { broker, signal, answerNext, host, turns } = setup()
    answerNext('approve-session')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    broker.turnEnded('chat-a')
    turns.set('chat-a', 'turn-2')
    broker.stop()
    expect(host.interrupt).toHaveBeenCalledWith('chat-a')
  })

  it('Stop of a chat that holds "Always" but has no turn running stops nothing', async () => {
    const { broker, signal, answerNext, host, turns } = setup()
    answerNext('approve-session')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    turns.delete('chat-a')
    broker.turnEnded('chat-a')
    broker.stop('chat-a')
    expect(host.interrupt).not.toHaveBeenCalled()
  })

  it('ends the action under way when the turn ends or the agent hangs up', async () => {
    const typing = () =>
      fakeDriver({
        type: vi.fn(
          (_text: string, signal: AbortSignal) =>
            new Promise<void>((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(new ComputerDriverError('cancelled')))
            }),
        ),
      })
    // The user's own Stop of the turn.
    const first = typing()
    const a = setup({ driver: first.driver })
    a.answerNext('approve-session')
    await a.broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, a.signal)
    const long = a.broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'long' }, a.signal)
    await vi.waitFor(() => expect(first.driver.type).toHaveBeenCalled())
    a.broker.turnEnded('chat-a')
    await expect(long).rejects.toThrow(AgentToolError)
    expect(first.driver.close).toHaveBeenCalled()

    // The engine cancelled the call.
    const second = typing()
    const b = setup({ driver: second.driver })
    b.answerNext('approve-session')
    await b.broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, b.signal)
    const call = new AbortController()
    const cancelled = b.broker.run(
      { threadId: 'chat-a' },
      { action: 'type', text: 'long' },
      call.signal,
    )
    await vi.waitFor(() => expect(second.driver.type).toHaveBeenCalled())
    call.abort()
    await expect(cancelled).rejects.toThrow(AgentToolError)
    expect(second.driver.close).toHaveBeenCalled()
  })

  it('drops an action that waited past the end of its turn, and keeps nobody in control', async () => {
    let release!: () => void
    const held = fakeDriver({
      key: vi.fn(() => new Promise<void>((resolve) => (release = resolve))),
    })
    const { broker, signal, answerNext, turns, statuses } = setup({ driver: held.driver })
    answerNext('approve-session')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    const first = broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'a' }, signal)
    await vi.waitFor(() => expect(release).toBeDefined())
    // A second action waits for the first; meanwhile the turn ends.
    const second = broker.run({ threadId: 'chat-a' }, { action: 'type', text: 'late' }, signal)
    turns.delete('chat-a')
    broker.turnEnded('chat-a')
    release()
    await first.catch(() => undefined)
    await expect(second).rejects.toThrow(/The turn ended/)
    expect(held.driver.type).not.toHaveBeenCalled()
    expect(broker.status().controlling).toEqual([])
    expect(statuses.at(-1)?.controlling).toEqual([])
  })

  it('turning it off ends every permission and closes the helper, without stopping turns', async () => {
    const { broker, signal, answerNext, host, driver } = setup()
    answerNext('approve-session')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    const status = broker.setEnabled(false)
    expect(status).toEqual({ available: true, enabled: false, controlling: [] })
    expect(driver.close).toHaveBeenCalled()
    expect(host.interrupt).not.toHaveBeenCalled()
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow(/Computer use is off/)
  })

  it('ends an unanswered ask with its turn', async () => {
    const { broker, signal, asks, resolved, statuses } = setup()
    const pending = broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    await vi.waitFor(() => expect(asks()).toHaveLength(1))
    broker.turnEnded('chat-a')
    await expect(pending).rejects.toThrow(AgentToolError)
    expect(resolved()).toEqual([asks()[0]!.id])
    expect(statuses).toEqual([])
  })

  it('refuses points outside the picture and unknown keys without acting', async () => {
    const { broker, signal, answerNext, calls, asks } = setup()
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'hyper+x' }, signal),
    ).rejects.toThrow(/not a key name/)
    // A wrong key name is refused before the user is bothered.
    expect(asks()).toEqual([])
    answerNext('approve')
    await expect(
      broker.run(
        { threadId: 'chat-a' },
        { action: 'click', x: 1280, y: 5, button: 'left', clicks: 1 },
        signal,
      ),
    ).rejects.toThrow(/outside the screenshot, which is 1280 x 720/)
    await broker.run({ threadId: 'chat-a' }, { action: 'key', keys: 'ctrl+shift+t' }, signal)
    await broker.run(
      { threadId: 'chat-a' },
      { action: 'scroll', x: 0, y: 719, dx: 0, dy: 3 },
      signal,
    )
    expect(calls).toEqual([
      ['key', { modifiers: ['ctrl', 'shift'], key: 't' }],
      ['scroll', { x: 0, y: 1079 }, 0, 3],
    ])
  })

  it('passes a driver failure on in words the agent can read', async () => {
    const failing = fakeDriver({
      screenshot: vi.fn(async () => {
        throw new ComputerDriverError('The screen could not be read: it may be locked.')
      }),
    })
    const { broker, signal, answerNext } = setup({ driver: failing.driver })
    answerNext('approve')
    await expect(
      broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal),
    ).rejects.toThrow('The screen could not be read: it may be locked.')
  })

  it('runs one action at a time', async () => {
    let inside = 0
    let most = 0
    const counting = fakeDriver({
      key: vi.fn(async () => {
        inside += 1
        most = Math.max(most, inside)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inside -= 1
      }),
    })
    const { broker, signal, answerNext } = setup({ driver: counting.driver })
    answerNext('approve')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    await Promise.all(
      ['a', 'b', 'c'].map((key) =>
        broker.run({ threadId: 'chat-a' }, { action: 'key', keys: key }, signal),
      ),
    )
    expect(most).toBe(1)
  })

  it('Stop all releases every chat and closes the helper', async () => {
    const { broker, signal, answerNext, driver, statuses } = setup()
    answerNext('approve-session')
    await broker.run({ threadId: 'chat-a' }, { action: 'screenshot' }, signal)
    broker.release()
    expect(driver.close).toHaveBeenCalled()
    expect(statuses.at(-1)?.controlling).toEqual([])
  })
})

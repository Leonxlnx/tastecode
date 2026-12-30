import type { ChatActivity, ChatSummary } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const muted = vi.hoisted(() => new Set<string>())
vi.mock('./features/sidebar/muted', () => ({ isMuted: (chat: string) => muted.has(chat) }))
import {
  attentionReport,
  awakeCount,
  createChatSignals,
  modeOf,
  reportedState,
  runningCount,
  sameReport,
  WORKING_REPEAT_MS,
  workingCount,
} from './attention'
import { COMMAND_AWAKE_MS } from './engine/shell/background'
import type { ChatNotificationMode } from './shell'

const chat = (
  id: string,
  activity?: ChatActivity,
  over: Partial<ChatSummary> = {},
): ChatSummary => ({
  id,
  title: `Chat ${id}`,
  cwd: 'E:/work/app',
  agent: 'codex',
  created: 1,
  updated: 1,
  state:
    activity === 'approval' || activity === 'input'
      ? 'waiting'
      : activity === 'failed'
        ? 'failed'
        : activity
          ? 'running'
          : 'idle',
  unread: false,
  ...(activity ? { activity } : {}),
  ...over,
})

/** Lets the reports owed for this task go out. */
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve))

function shell(mode: ChatNotificationMode = 'needs-you') {
  const bridge = {
    reportChatAttention: vi.fn(),
    reportRunningAgents: vi.fn(),
    reportWorkingAgents: vi.fn(),
  }
  const onRunning = vi.fn()
  let current = mode
  const signals = createChatSignals({ bridge, mode: () => current, onRunning })
  return {
    bridge,
    onRunning,
    signals,
    setMode: (next: ChatNotificationMode) => (current = next),
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('which chats count', () => {
  const chats = [
    chat('a', 'starting'),
    chat('b', 'working'),
    chat('c', 'queued'),
    chat('d', 'approval'),
    chat('e', 'input'),
    chat('f', 'failed'),
    chat('g'),
    chat('h', 'working', { kind: 'side' }),
    chat('i', 'approval', { kind: 'inline' }),
  ]

  it('reports what each chat does in the shell’s words, queued prompts as working', () => {
    expect(chats.map(reportedState)).toEqual([
      'working',
      'working',
      'working',
      'approval',
      'input',
      'failed',
      undefined,
      'working',
      'approval',
    ])
  })

  it('counts a turn under way as running, also while it waits on you, never a queue alone', () => {
    // a, b, d, e, and the side chat's and the editor's turns.
    expect(runningCount(chats)).toBe(6)
  })

  it('counts only agents at work as working: not one waiting on you, not a queue', () => {
    // a, b and the side chat.
    expect(workingCount(chats)).toBe(3)
  })

  it('counts what goes on after a turn: a restart would end it, and it keeps the computer awake', () => {
    const now = 10 * COMMAND_AWAKE_MS
    const helpers = chat('a', undefined, {
      background: { agents: 2, commands: 0, since: 1, busy: true },
    })
    const command = (newestCommandAt: number, busy: boolean) =>
      chat('b', undefined, {
        background: { agents: 0, commands: 1, since: 1, newestCommandAt, busy },
      })
    const young = command(now, true)
    const older = command(now - COMMAND_AWAKE_MS + 1, false)
    const old = command(now - COMMAND_AWAKE_MS, false)
    expect([helpers, young, older, old].map((one) => runningCount([one]))).toEqual([1, 1, 0, 0])
    expect([helpers, young, older, old].map((one) => awakeCount([one], now))).toEqual([1, 1, 1, 0])
    // No agent is in a turn: nothing plays the sounds and marks of one.
    expect(workingCount([helpers, young])).toBe(0)
    // The chat is at work while its helpers are; a command left running says nothing of it.
    expect([helpers, young].map(reportedState)).toEqual(['working', undefined])
  })

  it('lets the computer sleep while a chat waits on you, unless more helpers go on than ask', () => {
    const now = 10 * COMMAND_AWAKE_MS
    const ask = (id: string) => ({ id, kind: 'approval' as const, text: 'pnpm test', since: 1 })
    const helpers = (agents: number, activity: ChatActivity, asks: number) =>
      chat('a', activity, {
        background: { agents, commands: 0, since: 1, busy: true },
        waiting: Array.from({ length: asks }, (_, at) => ask(`w${at}`)),
      })
    // The only helper asks, or all of them do.
    expect(awakeCount([helpers(1, 'approval', 1)], now)).toBe(0)
    expect(awakeCount([helpers(1, 'input', 0)], now)).toBe(0)
    expect(awakeCount([helpers(2, 'approval', 2)], now)).toBe(0)
    // One asks and two work on.
    expect(awakeCount([helpers(3, 'approval', 1)], now)).toBe(1)
    // A turn waits beside a command that is still young.
    const command = { agents: 0, commands: 1, since: 1, newestCommandAt: now, busy: true }
    expect(awakeCount([chat('a', 'approval', { background: command })], now)).toBe(0)
    // A restart would still end what goes on.
    expect(runningCount([helpers(1, 'approval', 1)])).toBe(1)
  })

  it('says that a helper waits for you, while its chat works or rests', () => {
    const asks = (id: string, kind: 'approval' | 'question' = 'approval') => ({
      id: `helper:${id}`,
      kind,
      text: 'Beans: Count the beans',
      helper: id,
      since: 1,
    })
    const background = { agents: 2, commands: 0, since: 1, busy: true }
    const works = chat('a', 'working', { waiting: [asks('c1')] })
    const rests = (...waiting: ReturnType<typeof asks>[]) =>
      chat('b', undefined, { background, waiting })
    expect(reportedState(works)).toBe('approval')
    expect(reportedState(rests(asks('c1', 'question')))).toBe('input')
    // Its agent computes on whatever a helper asks; at rest, what goes on beside those that ask.
    expect(awakeCount([works])).toBe(1)
    expect(awakeCount([rests(asks('c1'))])).toBe(1)
    expect(awakeCount([rests(asks('c1'), asks('c2'))])).toBe(0)
  })

  it('leaves side chats and the editor’s agent out of the notifications', () => {
    expect(attentionReport(chats, 'needs-you')).toEqual({
      mode: 'needs-you',
      chats: [
        { id: 'a', title: 'Chat a', state: 'working' },
        { id: 'b', title: 'Chat b', state: 'working' },
        { id: 'c', title: 'Chat c', state: 'working' },
        { id: 'd', title: 'Chat d', state: 'approval' },
        { id: 'e', title: 'Chat e', state: 'input' },
        { id: 'f', title: 'Chat f', state: 'failed' },
      ],
    })
  })

  it('marks a muted chat, so the shell counts it and does not flash for it', () => {
    muted.add('a')
    const [a, b] = attentionReport([chat('a', 'input'), chat('b', 'input')], 'badge-only').chats
    muted.clear()
    expect(a).toEqual({ id: 'a', title: 'Chat a', state: 'input', muted: true })
    expect(b).toEqual({ id: 'b', title: 'Chat b', state: 'input' })
  })

  it('reads a chat the window made before the server listed it from its state', () => {
    const made = chat('new', undefined, { state: 'running' })
    expect(reportedState(made)).toBe('working')
    expect(runningCount([made])).toBe(1)
    expect(workingCount([made])).toBe(1)
  })

  it('leaves notifications to the page and asks the shell for the badge only, unless off', () => {
    expect(modeOf('all')).toBe('badge-only')
    expect(modeOf('needs-you')).toBe('badge-only')
    expect(modeOf('off')).toBe('off')
  })

  it('tells reports apart by mode, chat, state and title', () => {
    const one = attentionReport([chat('a', 'working')], 'needs-you')
    expect(sameReport(undefined, one)).toBe(false)
    expect(sameReport(one, attentionReport([chat('a', 'working')], 'needs-you'))).toBe(true)
    expect(sameReport(one, attentionReport([chat('a', 'working')], 'off'))).toBe(false)
    expect(sameReport(one, attentionReport([chat('a', 'input')], 'needs-you'))).toBe(false)
    expect(
      sameReport(one, attentionReport([chat('a', 'working', { title: 'B' })], 'needs-you')),
    ).toBe(false)
  })
})

describe('reporting', () => {
  it('reports nothing before the first list', async () => {
    const { bridge } = shell()
    await settle()
    expect(bridge.reportChatAttention).not.toHaveBeenCalled()
    expect(bridge.reportRunningAgents).not.toHaveBeenCalled()
    expect(bridge.reportWorkingAgents).not.toHaveBeenCalled()
  })

  it('makes one report of several lists in one task', async () => {
    const { bridge, signals } = shell()
    signals.list([chat('a', 'working')])
    signals.list([chat('a', 'approval')])
    signals.list([chat('a', 'input')])
    expect(bridge.reportChatAttention).not.toHaveBeenCalled()
    await settle()
    expect(bridge.reportChatAttention).toHaveBeenCalledTimes(1)
    expect(bridge.reportChatAttention).toHaveBeenLastCalledWith({
      mode: 'needs-you',
      chats: [{ id: 'a', title: 'Chat a', state: 'input' }],
    })
  })

  it('sends a report that says the same thing only once', async () => {
    const { bridge, signals } = shell()
    signals.list([chat('a', 'working'), chat('b')])
    await settle()
    // Another list in which only a chat at rest changed.
    signals.list([chat('a', 'working'), chat('b', undefined, { unread: true })])
    await settle()
    expect(bridge.reportChatAttention).toHaveBeenCalledTimes(1)
    expect(bridge.reportRunningAgents).toHaveBeenCalledTimes(1)
    expect(bridge.reportWorkingAgents).toHaveBeenCalledTimes(1)
  })

  it('reports an empty list once it is known: every chat at rest', async () => {
    const { bridge, signals } = shell()
    signals.list([])
    await settle()
    expect(bridge.reportChatAttention).toHaveBeenCalledWith({ mode: 'needs-you', chats: [] })
    expect(bridge.reportRunningAgents).toHaveBeenCalledWith(0)
    expect(bridge.reportWorkingAgents).toHaveBeenCalledWith(0)
  })

  it('reads the notification level at each report', async () => {
    const { bridge, signals, setMode } = shell('needs-you')
    signals.list([chat('a', 'working')])
    await settle()
    setMode('off')
    signals.list([chat('a', 'approval')])
    await settle()
    expect(bridge.reportChatAttention).toHaveBeenLastCalledWith({
      mode: 'off',
      chats: [{ id: 'a', title: 'Chat a', state: 'approval' }],
    })
  })

  it('reports the running count when it changes, to the shell and the update', async () => {
    const { bridge, onRunning, signals } = shell()
    signals.list([chat('a', 'working')])
    await settle()
    signals.list([chat('a', 'approval')])
    await settle()
    signals.list([chat('a')])
    await settle()
    expect(bridge.reportRunningAgents.mock.calls).toEqual([[1], [0]])
    expect(onRunning.mock.calls).toEqual([
      [1, 0],
      [1, 1],
      [0, 0],
    ])
  })

  it('tells the update which chats wait for you after it, as the server decides then', async () => {
    const { onRunning, signals } = shell()
    const background = { agents: 0, commands: 1, since: 1, newestCommandAt: 1, busy: true }
    const plan = { id: 'plan:1', kind: 'plan', text: 'Plan', since: 1 } as const
    const waits = [
      // Its agent is still being brought back for a message just sent.
      chat('starts', 'starting'),
      // At rest with a command left running.
      chat('stopped', undefined, { background, ended: { cut: true } }),
      chat('failed', 'failed', { background }),
      chat('planned', undefined, { background, waiting: [plan] }),
      chat('holds', 'queued', { background }),
    ]
    const goesOn = [
      chat('works', 'working', { ended: { cut: true } }),
      chat('rests', undefined, { background, ended: { said: 'Done.' } }),
    ]
    for (const one of waits) {
      signals.list([one, ...goesOn])
      await settle()
      signals.list([])
      await settle()
    }
    expect(onRunning.mock.calls).toEqual(
      waits.flatMap(() => [
        [3, 1],
        [0, 0],
      ]),
    )
  })

  it('repeats the working count while above zero, and stops at zero', async () => {
    const { bridge, signals } = shell()
    signals.list([chat('a', 'working'), chat('b', 'working')])
    await settle()
    expect(bridge.reportWorkingAgents.mock.calls).toEqual([[2]])
    vi.advanceTimersByTime(WORKING_REPEAT_MS * 2)
    expect(bridge.reportWorkingAgents.mock.calls).toEqual([[2], [2], [2]])
    // Waiting on you: not at work.
    signals.list([chat('a', 'approval'), chat('b')])
    await settle()
    vi.advanceTimersByTime(WORKING_REPEAT_MS * 3)
    expect(bridge.reportWorkingAgents.mock.calls).toEqual([[2], [2], [2], [0]])
  })

  it('lets the computer sleep once a command that goes on after the turn grew old', async () => {
    vi.useFakeTimers()
    const { bridge, signals } = shell()
    signals.list([
      chat('a', undefined, {
        background: {
          agents: 0,
          commands: 1,
          since: 1,
          newestCommandAt: Date.now() - COMMAND_AWAKE_MS + WORKING_REPEAT_MS * 1.5,
          busy: false,
        },
      }),
    ])
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(WORKING_REPEAT_MS)
    expect(bridge.reportWorkingAgents.mock.calls).toEqual([[1], [1]])
    await vi.advanceTimersByTimeAsync(WORKING_REPEAT_MS * 3)
    expect(bridge.reportWorkingAgents.mock.calls).toEqual([[1], [1], [0]])
  })

  it('stops repeating once disposed', async () => {
    const { bridge, signals } = shell()
    signals.list([chat('a', 'working')])
    await settle()
    signals.dispose()
    vi.advanceTimersByTime(WORKING_REPEAT_MS * 3)
    signals.list([chat('a')])
    await settle()
    expect(bridge.reportWorkingAgents.mock.calls).toEqual([[1]])
  })

  it('works with a shell that lacks a call', async () => {
    const signals = createChatSignals({ bridge: {}, mode: () => 'needs-you' })
    signals.list([chat('a', 'working')])
    await settle()
    vi.advanceTimersByTime(WORKING_REPEAT_MS)
  })

  it('costs one pass over the list per report, not per streamed delta', async () => {
    // A list is sent on status changes only; text streaming sends none. A report reads each
    // chat a fixed number of times (attention, running, working), whatever came before.
    const reads = { count: 0 }
    const watched = (id: string) =>
      new Proxy(chat(id, 'working'), {
        get(target, key, receiver) {
          if (key === 'activity') reads.count += 1
          return Reflect.get(target, key, receiver) as unknown
        },
      })
    const { signals } = shell()
    const chats = Array.from({ length: 50 }, (_, at) => watched(`c${at}`))
    signals.list(chats)
    await settle()
    expect(reads.count).toBeLessThanOrEqual(50 * 6)
  })
})

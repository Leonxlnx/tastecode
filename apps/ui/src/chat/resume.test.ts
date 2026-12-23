// @vitest-environment happy-dom
// "Continue at <reset time>": the line that must hold (Leon, 3 November) is that an armed turn
// never goes out on another account, never by itself on anything but the account it was armed
// on, and never twice. Every test here fails if that could happen.
import type { Agent, AgentAccount, ChatSetup } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  armedNow,
  armResume,
  decide,
  disarmResume,
  fireDue,
  GRACE_MS,
  reloadResumes,
  type Armed,
  type Look,
} from './resume'

const T0 = Date.UTC(2026, 11, 17, 4, 0)
const RESET = T0 + 60_000
const SETUP: ChatSetup = { agent: 'codex', model: 'gpt', effort: 'medium', mode: 'auto' }

function account(id: string, standing: AgentAccount['standing'], until?: number): AgentAccount {
  return {
    id,
    builtIn: id === 'default',
    signedIn: true,
    limits: [
      {
        id: 'five_hour',
        label: '5-hour limit',
        percent: standing === 'ready' ? 10 : 100,
        kind: 'session',
        ...(until ? { resetsAt: until } : {}),
      },
    ],
    standing,
    ...(until ? { until } : {}),
  }
}

function agents(own: AgentAccount, spare = account('work', 'ready')): Agent[] {
  return [
    {
      id: 'codex',
      name: 'Codex',
      installed: true,
      active: 'default',
      chosen: 'default',
      accounts: [own, spare],
      models: [],
      modes: ['auto'],
      can: { accounts: true, images: false, questions: false, stop: true, plan: false },
    } as unknown as Agent,
  ]
}

const ENTRY: Armed = { turn: 'turn-1', at: RESET, agent: 'codex', account: 'default', setup: SETUP }

const look = (over: Partial<Look> = {}): Look => ({
  now: T0,
  started: T0 - 1_000,
  agents: agents(account('default', 'held', RESET)),
  chatAgent: 'codex',
  chatAccount: 'default',
  busy: false,
  ...over,
})

beforeEach(() => {
  localStorage.clear()
  reloadResumes()
})
afterEach(() => vi.useRealTimers())

describe('decide', () => {
  it('waits while the account is full and its reset has not come', () => {
    expect(decide(ENTRY, look())).toBe('wait')
    expect(decide(ENTRY, look({ now: RESET + GRACE_MS - 1 }))).toBe('wait')
  })

  it('sends once the readings say the account is back, or a minute after its reset', () => {
    expect(decide(ENTRY, look({ agents: agents(account('default', 'ready')) }))).toBe('send')
    expect(decide(ENTRY, look({ now: RESET + GRACE_MS }))).toBe('send')
  })

  it('never sends when the chat is on another account by then, whatever the readings', () => {
    for (const standing of ['ready', 'held', 'spent', 'unknown'] as const)
      for (const now of [T0, RESET, RESET + GRACE_MS, RESET + 3_600_000])
        expect(
          decide(
            ENTRY,
            look({ now, chatAccount: 'work', agents: agents(account('default', standing)) }),
          ),
        ).toBe('drop')
  })

  it('never sends on another agent', () => {
    expect(decide(ENTRY, look({ chatAgent: 'claude-code', now: RESET + GRACE_MS }))).toBe('drop')
  })

  it('drops when the reset moved later, the account is gone, or it was signed out', () => {
    const moved = account('default', 'held', RESET + 3_600_000)
    expect(decide(ENTRY, look({ agents: agents(moved), now: RESET + GRACE_MS }))).toBe('drop')
    const gone = agents(account('other', 'ready'))
    expect(decide(ENTRY, look({ agents: gone }))).toBe('drop')
    const out = { ...account('default', 'off'), signedIn: false }
    expect(decide(ENTRY, look({ agents: agents(out) }))).toBe('drop')
  })

  it('waits while a turn runs, and drops when the chat moved on past the stopped turn', () => {
    const ready = agents(account('default', 'ready'))
    expect(decide(ENTRY, look({ agents: ready, busy: true }))).toBe('wait')
    expect(decide(ENTRY, look({ agents: ready, newer: true }))).toBe('drop')
  })

  it('does not send late after the app was closed at the reset time: it asks instead', () => {
    const ready = agents(account('default', 'ready'))
    expect(
      decide(ENTRY, look({ agents: ready, started: RESET + GRACE_MS + 1, now: RESET + 7_200_000 })),
    ).toBe('missed')
  })

  // Exhaustive over the inputs that could tempt it: every account state, a spare with room,
  // every time; a "send" only ever comes with the chat on the armed agent and account.
  it('only ever says send for the account it was armed on', () => {
    const standings = ['ready', 'held', 'spent', 'unknown', 'off'] as const
    for (const own of standings)
      for (const spare of standings)
        for (const chatAccount of [undefined, 'default', 'work'])
          for (const now of [T0, RESET, RESET + GRACE_MS, RESET + 86_400_000]) {
            const said = decide(
              ENTRY,
              look({
                now,
                chatAccount,
                agents: agents(account('default', own), account('work', spare)),
              }),
            )
            if (said === 'send') expect(chatAccount ?? 'default').toBe('default')
            if (chatAccount === 'work') expect(said).toBe('drop')
          }
  })
})

describe('fireDue', () => {
  const deps = (over: Partial<Look> = {}) => {
    const sent: { chat: string; setup: ChatSetup }[] = []
    const refresh = vi.fn()
    const read = vi.fn()
    return {
      sent,
      refresh,
      read,
      deps: {
        look: () => look(over),
        send: (chat: string, setup: ChatSetup) => sent.push({ chat, setup }),
        read,
        refresh,
      },
    }
  }

  it('sends the armed turn once, with no account of its own to move to', async () => {
    armResume('chat-1', { ...ENTRY, setup: { ...SETUP, account: 'work' } })
    const { sent, deps: d } = deps({ now: RESET + GRACE_MS })
    await fireDue(d)
    await fireDue(d)
    await Promise.all([fireDue(d), fireDue(d)])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.chat).toBe('chat-1')
    expect(sent[0]?.setup).not.toHaveProperty('account')
    expect(sent[0]?.setup.agent).toBe('codex')
    expect(armedNow()).toEqual({})
  })

  it('reads a chat not opened since the start before it sends, and only when it is time', async () => {
    armResume('chat-1', ENTRY)
    const early = deps({ now: RESET, unread: true })
    await fireDue(early.deps)
    expect(early.read).not.toHaveBeenCalled()
    const due = deps({ now: RESET + GRACE_MS, unread: true })
    await fireDue(due.deps)
    expect(due.read).toHaveBeenCalledWith('chat-1')
    expect(due.sent).toEqual([])
    expect(Object.keys(armedNow())).toEqual(['chat-1'])
    // Read by now: it went on from the phone meanwhile, so nothing is sent.
    const read = deps({ now: RESET + GRACE_MS, newer: true })
    await fireDue(read.deps)
    expect(read.sent).toEqual([])
    expect(armedNow()).toEqual({})
  })

  it('never sends when the chat moved to another account, even with that account free', async () => {
    armResume('chat-1', ENTRY)
    const { sent, deps: d } = deps({ now: RESET + GRACE_MS, chatAccount: 'work' })
    await fireDue(d)
    expect(sent).toEqual([])
    expect(armedNow()).toEqual({})
  })

  it('does nothing before its time, by a fake clock, and asks for fresh readings at it', async () => {
    armResume('chat-1', ENTRY)
    const early = deps({ now: RESET - 1 })
    await fireDue(early.deps)
    expect(early.sent).toEqual([])
    expect(early.refresh).not.toHaveBeenCalled()
    const at = deps({ now: RESET })
    await fireDue(at.deps)
    expect(at.sent).toEqual([])
    expect(at.refresh).toHaveBeenCalledTimes(1)
    expect(Object.keys(armedNow())).toEqual(['chat-1'])
  })

  it('survives a restart before its time and goes once after it, not after a second restart', async () => {
    armResume('chat-1', ENTRY)
    reloadResumes() // the window started again; the storage kept it
    expect(armedNow()['chat-1']).toEqual(ENTRY)
    const { sent, deps: d } = deps({ now: RESET + GRACE_MS })
    await fireDue(d)
    reloadResumes()
    await fireDue(d)
    expect(sent).toHaveLength(1)
  })

  it('drops, without sending, an arming whose time passed while the app was closed', async () => {
    armResume('chat-1', ENTRY)
    reloadResumes()
    const { sent, deps: d } = deps({
      now: RESET + 7_200_000,
      started: RESET + 7_000_000,
      agents: agents(account('default', 'ready')),
    })
    await fireDue(d)
    expect(sent).toEqual([])
    expect(armedNow()).toEqual({})
  })

  it('never keeps an entry that does not name its account', async () => {
    localStorage.setItem(
      'yolren.chat.resumeAt',
      JSON.stringify({ 'chat-1': { turn: 'turn-1', at: RESET } }),
    )
    reloadResumes()
    const { sent, deps: d } = deps({ now: RESET + GRACE_MS })
    await fireDue(d)
    expect(sent).toEqual([])
  })

  it('is dropped by Don’t continue', async () => {
    armResume('chat-1', ENTRY)
    disarmResume('chat-1')
    const { sent, deps: d } = deps({ now: RESET + GRACE_MS })
    await fireDue(d)
    expect(sent).toEqual([])
  })

  it('goes out from one window only when two look at once', async () => {
    armResume('chat-1', ENTRY)
    const held = new Set<string>()
    // Web Locks as two windows share them: the second asks while the first holds the lock.
    vi.stubGlobal('navigator', {
      locks: {
        request: async (
          name: string,
          _options: unknown,
          fn: (lock: object | null) => Promise<void> | void,
        ) => {
          if (held.has(name)) return fn(null)
          held.add(name)
          try {
            await new Promise((done) => setTimeout(done, 5))
            return await fn({})
          } finally {
            held.delete(name)
          }
        },
      },
    })
    const one = deps({ now: RESET + GRACE_MS })
    const two = deps({ now: RESET + GRACE_MS })
    await Promise.all([fireDue(one.deps), fireDue(two.deps)])
    vi.unstubAllGlobals()
    expect(one.sent.length + two.sent.length).toBe(1)
  })
})

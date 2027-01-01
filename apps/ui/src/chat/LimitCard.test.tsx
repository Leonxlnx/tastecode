// @vitest-environment happy-dom
// The designer's limit card: every way forward is the person's own click. Nothing on the card
// sends, moves the chat, arms or spends by itself.
import type { Agent, AgentAccount, ChatSetup } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agents } from '../agents'
import { RESET_WORDS } from '../ResetButton'
import { CONTINUE, LimitCard } from './Cards'
import { armedNow, armResume, reloadResumes } from './resume'

const NOW = Date.UTC(2026, 11, 17, 4, 0)
const BACK = NOW + 60_000
let now: Agents = { known: true, complete: true, agents: [] }
const spendReset = vi.fn()
const setChatSetup = vi.fn()

vi.mock('../agents', async (actual) => ({
  ...(await actual<typeof import('../agents')>()),
  useAgents: () => now,
  useNow: () => NOW,
  spendReset: (...args: unknown[]) => spendReset(...args),
}))
vi.mock('./store', async (actual) => ({
  ...(await actual<typeof import('./store')>()),
  setChatSetup: (...args: unknown[]) => setChatSetup(...args),
}))
vi.mock('../settingsAsk', () => ({ askSettings: vi.fn() }))
// The running mark paints in a worker, which the test page has not.
vi.mock('../icons', async (actual) => ({
  ...(await actual<typeof import('../icons')>()),
  RunningIcon: () => null,
}))

const SETUP: ChatSetup = { agent: 'codex', model: 'gpt', effort: 'medium', mode: 'auto' }

function account(id: string, full: boolean, more: Partial<AgentAccount> = {}): AgentAccount {
  return {
    id,
    builtIn: id === 'default',
    signedIn: true,
    email: `${id}@example.com`,
    limits: [
      {
        id: 'five_hour',
        label: '5-hour',
        percent: full ? 100 : 20,
        kind: 'session',
        ...(full ? { resetsAt: BACK } : {}),
      },
    ],
    standing: full ? 'held' : 'ready',
    ...(full ? { until: BACK } : {}),
    ...more,
  }
}

function set(accounts: AgentAccount[]) {
  now = {
    known: true,
    complete: true,
    agents: [
      {
        id: 'codex',
        name: 'Codex',
        installed: true,
        active: 'default',
        chosen: 'default',
        accounts,
        models: [],
        modes: ['auto'],
        can: { accounts: true, images: false, questions: false, stop: true, plan: false },
      } as unknown as Agent,
    ],
  }
}

let host: HTMLDivElement
let root: Root
const onSay = vi.fn()

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  reloadResumes()
  spendReset.mockReset()
  setChatSetup.mockReset()
  onSay.mockReset()
  host = document.createElement('div')
  // Menus open in the app's own frame.
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

function render() {
  act(() =>
    root.render(
      <LimitCard
        chat="chat-1"
        turn="turn-1"
        agent="codex"
        account="default"
        setup={SETUP}
        busy={false}
        onSay={onSay}
      />,
    ),
  )
}
const buttons = () => [...host.querySelectorAll('button')]
const button = (text: string) => buttons().find((one) => one.textContent?.startsWith(text))
const click = (text: string, detail = 1) =>
  act(() => {
    button(text)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
  })

describe('LimitCard', () => {
  it('offers the ways forward and does nothing by itself', async () => {
    vi.useFakeTimers()
    set([account('default', true, { resets: 2 }), account('work', false)])
    render()
    expect(host.textContent).toContain('2 resets left on this account.')
    expect(button('Continue in work')).toBeTruthy()
    expect(button('Continue at')).toBeTruthy()
    expect(button(RESET_WORDS.use)).toBeTruthy()
    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(onSay).not.toHaveBeenCalled()
    expect(setChatSetup).not.toHaveBeenCalled()
    expect(spendReset).not.toHaveBeenCalled()
    expect(armedNow()).toEqual({})
  })

  it('says large how long it takes, and fills the agent’s logo by how much of the window is gone', () => {
    const left = () => host.querySelector('.yl-limitc__left')?.textContent
    const lit = () =>
      host.querySelector<HTMLElement>('.f-logodots canvas')!.style.getPropertyValue('--done')
    const until = (ms: number, label = '5-hour') => {
      const limits = [{ id: 'one', label, percent: 100, kind: 'session', resetsAt: NOW + ms }]
      set([account('default', true, { until: NOW + ms, limits } as Partial<AgentAccount>)])
      render()
    }
    const HOUR = 3_600_000
    until(3 * HOUR + 24 * 60_000)
    expect([left(), lit()]).toEqual(['3h24m', '32%'])
    expect(host.textContent).toMatch(/reached its 5-hour limitBack at \d/)
    until(53 * HOUR, 'Weekly')
    expect([left(), lit()]).toEqual(['2d5h', '68.5%'])
    expect(host.textContent).toMatch(/Back (Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day \d/)
    until(2 * HOUR)
    expect(left()).toBe('2h')
    until(10_000)
    expect(left()).toBe('1m')
    // A window nobody knows the length of: nothing of it is said to have gone by.
    until(HOUR, 'Included')
    expect([left(), lit()]).toEqual(['1h', '0%'])
    // Back: whole, with nothing to wait for.
    set([account('default', false)])
    render()
    expect([left(), lit()]).toEqual([undefined, '100%'])
  })

  it('names the limit the account waits for when two are full, and fills the logo by that one', () => {
    const HOUR = 3_600_000
    const limits = [
      { id: 'five', label: '5-hour', percent: 100, kind: 'session', resetsAt: NOW + 2 * HOUR },
      { id: 'week', label: 'Weekly', percent: 100, kind: 'week', resetsAt: NOW + 77 * HOUR },
    ] as AgentAccount['limits']
    set([account('default', true, { limits, until: NOW + 77 * HOUR, standing: 'spent' })])
    render()
    expect(host.querySelector('.yl-limitc__left')?.textContent).toBe('3d5h')
    expect(host.textContent).toContain('reached its weekly limit')
    expect(
      host.querySelector<HTMLElement>('.f-logodots canvas')!.style.getPropertyValue('--done'),
    ).toBe('54.2%')
  })

  it('offers another account only when it is signed in and has room', () => {
    set([account('default', true), account('work', true)])
    render()
    expect(button('Continue in')).toBeUndefined()
    set([account('default', true), account('work', false, { signedIn: false, standing: 'off' })])
    render()
    expect(button('Continue in')).toBeUndefined()
  })

  it('moves this chat to the other account and carries on, only on the click', () => {
    set([account('default', true), account('work', false)])
    render()
    // By name, with what it has left; it is the one thing to do next.
    expect(button('Continue in work')!.title).toBe('work@example.com')
    expect(button('Continue in work')!.hasAttribute('data-ink')).toBe(true)
    expect(host.querySelectorAll('[data-ink]')).toHaveLength(1)
    expect(host.textContent).toContain('work has 80% left.')
    click('Continue in work')
    expect(setChatSetup).toHaveBeenCalledTimes(1)
    expect(setChatSetup).toHaveBeenCalledWith('chat-1', { account: 'work' })
    expect(onSay).toHaveBeenCalledTimes(1)
    expect(onSay).toHaveBeenCalledWith(CONTINUE)
  })

  it('offers the first in line of several, and all of them behind Accounts, those with room first', () => {
    set([
      account('default', true),
      account('full', true, { plan: 'max' }),
      account('work', false, { plan: 'max' }),
      account('team', false),
      account('away', false, { signedIn: false, standing: 'off' }),
    ])
    render()
    expect(button('Continue in work')).toBeTruthy()
    click('Accounts')
    expect(setChatSetup).not.toHaveBeenCalled()
    expect(onSay).not.toHaveBeenCalled()
    const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(rows().map((row) => row.textContent)).toEqual([
      'workMax20% used5h',
      'teamteam@example.com20% used5h',
      expect.stringMatching(/^fullMax100% used5h · back /),
    ])
    act(() => rows()[1]!.click())
    expect(setChatSetup).toHaveBeenCalledTimes(1)
    expect(setChatSetup).toHaveBeenCalledWith('chat-1', { account: 'team' })
    expect(onSay).toHaveBeenCalledTimes(1)
    expect(onSay).toHaveBeenCalledWith(CONTINUE)
  })

  it('offers another agent where no account of this one has room, and moves the chat there', () => {
    const codex = (accounts: AgentAccount[]) => {
      set(accounts)
      now.agents.push({
        ...now.agents[0]!,
        id: 'claude-code',
        name: 'Claude Code',
        accounts: [account('default', false), account('team', false)],
        models: [{ id: 'opus', name: 'Opus', efforts: ['high'], default: true }],
      } as unknown as Agent)
    }
    // An account of its own goes first.
    codex([account('default', true), account('work', false)])
    render()
    expect(button('Continue in work')).toBeTruthy()
    expect(button('Continue in Claude Code')).toBeUndefined()
    codex([account('default', true), account('work', true)])
    render()
    expect(host.textContent).toContain('Claude Code has 80% left.')
    expect(host.querySelectorAll('[data-ink]')).toHaveLength(1)
    click('Continue in Claude Code')
    const moved = expect.objectContaining({
      agent: 'claude-code',
      model: 'opus',
      account: 'default',
    })
    expect(setChatSetup).toHaveBeenCalledExactlyOnceWith('chat-1', moved)
    expect(onSay).toHaveBeenCalledExactlyOnceWith(CONTINUE, { setup: moved })
    expect(onSay.mock.lastCall?.[1].setup.effort).toBeTypeOf('string')
    // Every one of them stands behind Accounts too.
    click('Accounts')
    const rows = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    act(() => rows.at(-1)!.click())
    expect(onSay).toHaveBeenLastCalledWith(CONTINUE, {
      setup: expect.objectContaining({ agent: 'claude-code', account: 'team' }),
    })
  })

  it('offers no API connection to go on in, as a chat can’t move to one', () => {
    set([account('default', true)])
    now.agents.push({
      ...now.agents[0]!,
      id: 'api:mine',
      name: 'My API',
      accounts: [account('default', false)],
      models: [{ id: 'm', name: 'M', efforts: [], default: true }],
    } as unknown as Agent)
    render()
    expect(host.textContent).not.toContain('My API')
    expect(button('Continue in')).toBeUndefined()
  })

  it('arms the turn on this chat’s own account, and Don’t continue drops it', () => {
    set([account('default', true), account('work', false)])
    render()
    click('Continue at')
    expect(armedNow()['chat-1']).toMatchObject({
      turn: 'turn-1',
      at: BACK,
      agent: 'codex',
      account: 'default',
    })
    expect(onSay).not.toHaveBeenCalled()
    expect(host.textContent).toMatch(/The turn carries on by itself at \d/)
    click('Don’t continue at')
    expect(armedNow()).toEqual({})
  })

  it('keeps an armed turn on screen after a restart, before the limits are read again', () => {
    set([{ ...account('default', false), limits: [], standing: 'unknown' }, account('work', false)])
    armResume('chat-1', {
      turn: 'turn-1',
      at: BACK,
      agent: 'codex',
      account: 'default',
      setup: SETUP,
    })
    render()
    expect(host.textContent).toMatch(/The turn carries on by itself at \d/)
    expect(button('Don’t continue at')).toBeTruthy()
    expect(onSay).not.toHaveBeenCalled()
  })

  it('spends one reset only after the confirming click, never on a double click or twice', async () => {
    set([account('default', true, { resets: 2 })])
    render()
    click(RESET_WORDS.use)
    expect(spendReset).not.toHaveBeenCalled()
    click(RESET_WORDS.cancel)
    expect(spendReset).not.toHaveBeenCalled()
    click(RESET_WORDS.use)
    // The second click of a double click on "Use a reset" lands on the confirming button.
    click(RESET_WORDS.confirm, 2)
    expect(spendReset).not.toHaveBeenCalled()
    click(RESET_WORDS.confirm)
    await act(async () => {})
    expect(spendReset).toHaveBeenCalledTimes(1)
    expect(spendReset).toHaveBeenCalledWith('codex', 'default')
    // Another window, or this one again, within the minute: no second spend.
    const { spendOnce } = await import('../ResetButton')
    expect(await spendOnce('codex', 'default')).toBe(false)
    expect(spendReset).toHaveBeenCalledTimes(1)
  })

  it('shows no reset to use when the account has none or is not full', () => {
    set([account('default', true)])
    render()
    expect(button(RESET_WORDS.use)).toBeUndefined()
    set([account('default', false, { resets: 2 })])
    render()
    expect(button(RESET_WORDS.use)).toBeUndefined()
  })
})

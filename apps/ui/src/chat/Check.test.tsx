// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Agent, ChatCheck, ClientMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const asked = vi.hoisted(() => [] as ClientMessage[])
const state = vi.hoisted(() => ({
  agents: { known: true, complete: true, agents: [] as unknown[] },
  refuse: '' as string,
}))
vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: ClientMessage) => asked.push(message),
    on: () => () => {},
  },
  shellName: () => 'Shell',
  request: async (make: (id: string) => ClientMessage) => {
    asked.push(make('q'))
    return state.refuse ? { ok: false, error: state.refuse } : { ok: true }
  },
}))
vi.mock('../agents', async (actual) => ({
  ...(await actual<typeof import('../agents')>()),
  agentsNow: () => state.agents,
  useAgents: () => state.agents,
  useAgentsSay: (ask: (agents: unknown) => boolean) => ask(state.agents),
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

import { CheckAct, CheckCards, checkers } from './Check'

const agent = (id: string, name: string, over: Partial<Agent> = {}): Agent => ({
  id,
  name,
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', signedIn: true, standing: 'ready', limits: [] } as never],
  models: [{ id: `${id}-1`, name: `${name} One`, default: true, efforts: [] }],
  modes: ['ask', 'full'],
  can: {},
  ...over,
})
const turn = (checks: ChatCheck[] = []) => ({
  id: 'turn:t1',
  kind: 'turn' as const,
  state: 'done' as const,
  ms: 1,
  files: [{ path: 'a.ts', added: 1, removed: 0 }],
  checks,
})
const check = (over: Partial<ChatCheck> = {}): ChatCheck => ({
  id: 'c1',
  agent: 'two',
  model: 'two-1',
  state: 'done',
  at: 1,
  ms: 42_000,
  report: '- `a.ts:1` Wrong.',
  ...over,
})

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

let root: Root
let box: HTMLElement
const said: string[] = []
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  asked.length = 0
  said.length = 0
  state.refuse = ''
  state.agents.agents = [agent('one', 'Agent One'), agent('two', 'Agent Two')]
  box = document.createElement('div')
  // Menus hang in the interface's own root.
  box.className = 'nd'
  document.body.append(box)
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
})
const button = (word: string) =>
  [...document.querySelectorAll('button')].find(
    (one) => one.textContent === word || one.getAttribute('aria-label') === word,
  )
const cards = (checks: ChatCheck[], busy = false) =>
  act(() =>
    root.render(
      <CheckCards chat="chat" turn={turn(checks)} busy={busy} onSay={(text) => said.push(text)} />,
    ),
  )

describe('who can check', () => {
  it('is any agent that asks first or can plan, the chat’s own last', () => {
    const writes = { modes: ['full' as const] }
    const agents = [
      agent('one', 'Agent One'),
      agent('two', 'Agent Two'),
      agent('plans', 'Plans', { ...writes, can: { plan: true } }),
      agent('writes', 'Writes', writes),
      agent('out', 'Out', { accounts: [{ id: 'default', signedIn: false } as never] }),
    ]
    state.agents.agents = agents
    expect(checkers({ known: true, complete: true, agents }, 'one').map((one) => one.id)).toEqual([
      'two',
      'plans',
      'one',
    ])
  })
})

describe('Have the changes checked', () => {
  const show = () =>
    act(() =>
      root.render(
        <>
          <CheckAct chat="chat" turn={turn()} own="one" hints={false} />
          <CheckCards chat="chat" turn={turn()} busy={false} onSay={() => {}} />
        </>,
      ),
    )

  it('asks for a check only once an agent is picked', async () => {
    show()
    act(() => button('Have the changes checked')!.click())
    expect(asked).toEqual([])
    const row = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"], [role="option"]')]
    expect(row.map((one) => one.textContent)).toEqual([
      expect.stringContaining('Agent Two'),
      expect.stringContaining('Agent One'),
    ])
    await act(async () => row[0]!.click())
    expect(asked).toEqual([
      {
        type: 'chat.check',
        id: 'q',
        chat: 'chat',
        turn: 'turn:t1',
        agent: 'two',
        model: 'two-1',
      },
    ])
  })

  it('says why a check could not start', async () => {
    state.refuse = 'This turn is still running.'
    show()
    act(() => button('Have the changes checked')!.click())
    await act(async () =>
      document.querySelector<HTMLElement>('[role^="menuitem"], [role="option"]')!.click(),
    )
    expect(box.querySelector('[role="alert"]')?.textContent).toBe(
      'The check could not start: This turn is still running.',
    )
  })

  it('is not there when no agent can check', () => {
    state.agents.agents = [agent('writes', 'Writes', { modes: ['full'] })]
    show()
    expect(button('Have the changes checked')).toBeUndefined()
  })
})

describe('what a check shows', () => {
  it('runs with a Stop of its own', () => {
    const { ms: _ms, report: _report, ...running } = check({ state: 'running' })
    cards([running])
    expect(box.textContent).toContain('Agent Two is checking the changes')
    act(() => button('Stop')!.click())
    expect(asked).toEqual([{ type: 'chat.stopCheck', chat: 'chat', check: 'c1' }])
  })

  it('sends what it found to the chat’s agent, once, and not while that works', () => {
    cards([check()], true)
    expect(button('Send to the agent')!.disabled).toBe(true)
    cards([check()])
    expect(box.textContent).toContain('Agent Two checked the changes')
    expect(box.textContent).toContain('Agent Two One · 42s')
    act(() => button('Send to the agent')!.click())
    expect(said).toEqual([
      'Agent Two checked your changes and found this. Look into each point and fix the ones that hold.\n\n- `a.ts:1` Wrong.',
    ])
    expect(button('Sent to the agent')!.disabled).toBe(true)
  })

  it('has nothing to send when it found nothing, or was stopped', () => {
    cards([check({ report: 'No problems found.' })])
    expect(box.textContent).toContain('Agent Two found no problems')
    expect(box.querySelectorAll('button')).toHaveLength(0)
    cards([check({ state: 'stopped', report: '' })])
    expect(box.textContent).toContain('was stopped')
    expect(box.querySelectorAll('button')).toHaveLength(0)
  })

  it('says why it failed and can be asked again', async () => {
    cards([check({ state: 'failed', report: 'The account Work reached its plan limit.' })])
    expect(box.textContent).toContain('Agent Two could not finish the check')
    expect(box.textContent).toContain('reached its plan limit')
    await act(async () => button('Check again')!.click())
    expect(asked).toMatchObject([{ type: 'chat.check', turn: 'turn:t1', agent: 'two' }])
  })

  it('names the files it changed all the same, whatever it found', () => {
    cards([check({ report: 'No problems found.', changed: ['b.ts', 'src/c.ts'] })])
    expect(box.textContent).toContain('It also changed b.ts, src/c.ts.')
    cards([check({ changed: [1, 2, 3, 4, 5, 6, 7].map((i) => `${i}.ts`) })])
    expect(box.textContent).toContain('It also changed 1.ts, 2.ts, 3.ts, 4.ts, 5.ts and 2 more.')
    cards([check()])
    expect(box.textContent).not.toContain('also changed')
  })

  it('shows each agent’s newest check alone', () => {
    cards([
      check(),
      check({ id: 'c2', report: 'No problems found.' }),
      check({ id: 'c3', agent: 'one' }),
    ])
    expect([...box.querySelectorAll('.yl-files__title')].map((one) => one.textContent)).toEqual([
      'Agent Two found no problems',
      'Agent One checked the changes',
    ])
  })
})

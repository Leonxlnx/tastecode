// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatMode, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The host the window's stores listen to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: () => {},
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')

const tell = async (message: unknown) => {
  await act(async () => {
    for (const listener of heard) listener(message)
    // The agents store draws the agents' marks before it takes their state.
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}

const account = { id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }

/** An agent that can ask before it acts. */
const asks = {
  id: 'claude',
  name: 'Claude Code',
  logo: 'anthropic',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [account],
  models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['high'] }],
  modes: ['ask', 'auto', 'full'],
} as Agent

/** An agent whose declared capabilities leave Ask first out. */
const neverAsks = {
  id: 'grok',
  name: 'Grok',
  logo: 'grok',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [account],
  models: [{ id: 'grok-4', name: 'Grok 4', default: true, efforts: ['high'] }],
  modes: ['auto', 'full'],
} as Agent

/** An agent that declares it can't ask in any mode: it runs commands under Auto-approve too. */
const neverAsksAtAll = {
  ...neverAsks,
  id: 'cursor',
  name: 'Grok Build',
  models: [{ id: 'auto-model', name: 'Auto', default: true, efforts: ['high'] }],
  can: { ask: false },
} as Agent

const summaryOn = (agent: string): ChatSummary => ({
  id: `chat-${agent}`,
  title: 'A chat',
  cwd: '',
  agent,
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
})
const infoOn = (agent: string, model: string, mode: ChatMode = 'ask') =>
  ({
    setup: { agent, model, effort: 'high', mode },
    tasks: [],
    files: [],
    turns: 1,
    worked: 0,
    tokens: { in: 0, out: 0, cached: 0 },
    cost: 0,
  }) as ChatInfo

let root: Root
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  })

const notes = () => [...host.querySelectorAll('.yl-chat__note')].map((one) => one.textContent)

// S03-09: a chat set to Ask first on an agent that can't ask showed "Auto-approve" with no word.
describe('Ask first on an agent that cannot ask', () => {
  it('says once that the agent runs without asking', async () => {
    await act(async () =>
      root.render(<Composer chat={summaryOn('grok')} info={infoOn('grok', 'grok-4')} />),
    )
    await tell({ type: 'agents.state', complete: true, agents: [asks, neverAsks] })
    await flush()
    expect(notes()).toEqual(['Grok can’t ask first. It runs without asking.'])
    // The chip shows the mode the chat runs in.
    expect(host.textContent).toContain('Auto-approve')
  })

  // Its menu line reads "asks before commands", which this agent never does.
  it('says so under Auto-approve too, and not under Full access', async () => {
    const show = (mode: ChatMode) =>
      act(async () =>
        root.render(
          <Composer
            key={mode}
            chat={summaryOn('cursor')}
            info={infoOn('cursor', 'auto-model', mode)}
          />,
        ),
      )
    await show('auto')
    await tell({ type: 'agents.state', complete: true, agents: [asks, neverAsks, neverAsksAtAll] })
    await flush()
    expect(notes()).toEqual(['Grok Build can’t ask first. It runs without asking.'])
    await show('full')
    await flush()
    expect(notes()).toEqual([])
  })

  it('says nothing under Auto-approve where commands are asked for', async () => {
    await act(async () =>
      root.render(<Composer chat={summaryOn('grok')} info={infoOn('grok', 'grok-4', 'auto')} />),
    )
    await tell({ type: 'agents.state', complete: true, agents: [asks, neverAsks, neverAsksAtAll] })
    await flush()
    expect(notes()).toEqual([])
  })

  it('keeps Ask first, and says nothing, where the agent can ask', async () => {
    await act(async () =>
      root.render(<Composer chat={summaryOn('claude')} info={infoOn('claude', 'opus')} />),
    )
    await tell({ type: 'agents.state', complete: true, agents: [asks, neverAsks] })
    await flush()
    expect(notes()).toEqual([])
    expect(host.textContent).toContain('Ask first')
    expect(host.textContent).not.toContain('Auto-approve')
  })
})

// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

const account = (id: string) => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  limits: [],
  standing: 'ready',
})
const agent = (accounts: string[]) =>
  ({
    id: 'claude',
    name: 'Claude Code',
    logo: 'anthropic',
    installed: true,
    active: accounts[0],
    chosen: accounts[0],
    accounts: accounts.map(account),
    models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['high'] }],
    modes: ['ask', 'auto', 'full'],
  }) as Agent
const summary: ChatSummary = {
  id: 'chat-1',
  title: 'A chat',
  cwd: '',
  agent: 'claude',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
}
const info = {
  setup: { agent: 'claude', model: 'opus', effort: 'high', mode: 'ask' },
  tasks: [],
  files: [],
  turns: 1,
  worked: 0,
  tokens: { in: 0, out: 0, cached: 0 },
  cost: 0,
} as ChatInfo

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

const draw = async (inChat: boolean, accounts: string[]) => {
  await act(async () =>
    root.render(inChat ? <Composer chat={summary} info={info} /> : <Composer />),
  )
  await act(async () => {
    for (const listener of heard)
      listener({ type: 'agents.state', complete: true, agents: [agent(accounts)] })
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  })
}

describe('the chat box as the designer made it (3f0560e14)', () => {
  it('has the folder, its branch and where it runs on a line of their own under the card', async () => {
    await draw(false, ['default'])
    expect(host.querySelector('.yl-chat__tray [aria-label^="Project:"]')).not.toBeNull()
    expect(host.querySelector('.yl-chat__tray [aria-label^="Runs:"]')).not.toBeNull()
    expect(host.querySelector('.yl-chat__row [aria-label^="Project:"]')).toBeNull()
  })

  it('keeps the account to choose on that line when there is more than one', async () => {
    await draw(false, ['default', 'work'])
    expect(host.querySelector('.yl-chat__tray .yl-chat__chip--account')).not.toBeNull()
  })

  it('offers no Ultracode word in the bar (its place is inside the effort control)', async () => {
    await draw(true, ['default'])
    expect(host.querySelector('.yl-chat__part--mode')).toBeNull()
    expect(host.textContent).not.toContain('Ultracode')
  })
})

describe('the chat box in a started chat: the same box, smaller', () => {
  it('has no tray line for the folder and where it runs: the header names them', async () => {
    await draw(true, ['default'])
    expect(host.querySelector('.yl-chat[data-docked]')).not.toBeNull()
    expect(host.querySelector('.yl-chat__tray')).toBeNull()
    expect(host.querySelector('[aria-label^="Project:"]')).toBeNull()
    expect(host.querySelector('[aria-label^="Runs:"]')).toBeNull()
  })

  it('keeps the account to choose on its first line when there is more than one', async () => {
    await draw(true, ['default', 'work'])
    const account = host.querySelector('.yl-chat__row .yl-chat__chip--account')!
    expect(account).not.toBeNull()
    // The agent's logo is the model's: a second one in the row would mean something else.
    expect(account.querySelector('.yl-logo')).toBeNull()
    expect(account.querySelector('svg')).not.toBeNull()
  })

  it('keeps the same send button', async () => {
    await draw(true, ['default'])
    expect(host.querySelector('button.yl-chat__send[aria-label="Send"]')).not.toBeNull()
  })
})

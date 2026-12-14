// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The host the window's stores listen to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string }[])

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string }) => sent.push(message),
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

const claude = {
  id: 'claude-code',
  name: 'Claude Code',
  logo: 'anthropic',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'opus', name: 'Opus 5.5', default: true, efforts: ['high'] }],
} as Agent

const summary: ChatSummary = {
  id: 'chat-oc',
  title: 'Old OpenCode chat',
  cwd: '',
  agent: 'opencode',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
}
const info = {
  setup: { agent: 'opencode', model: 'opencode/big-pickle', effort: '', mode: 'ask' },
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
  localStorage.clear()
  sent.length = 0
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
const modelChip = () =>
  host.querySelector('.yl-chat__part--model')?.getAttribute('aria-label') ?? ''

// QA round 10, bug 4: an OpenCode chat in a build without OpenCode said "Claude Code doesn't
// list Opus 5.5 now. Pick another model to send." under an Opus 5.5 chip.
describe('a chat whose agent this build does not offer', () => {
  it("says so with the agent's name, and shows no other agent's model", async () => {
    await act(async () => root.render(<Composer chat={summary} info={info} />))
    await tell({
      type: 'agents.state',
      complete: true,
      agents: [claude],
      offered: ['claude-code', 'codex', 'grok', 'cursor'],
    })
    await flush()
    expect(notes()).toEqual(['OpenCode is not part of this build. This chat stays readable.'])
    expect(modelChip()).toBe('Model: opencode/big-pickle')
    expect(host.textContent).not.toContain('Opus 5.5')
    expect(host.textContent).not.toContain('Pick another model')
  })

  it('keeps the old words where the host does not say what the build offers', async () => {
    await act(async () => root.render(<Composer chat={summary} info={info} />))
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await flush()
    expect(notes().join(' ')).not.toContain('is not part of this build')
  })
})

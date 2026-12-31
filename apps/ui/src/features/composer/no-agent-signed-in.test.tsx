// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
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

const agent = (id: string, name: string, signedIn: boolean, model: string) =>
  ({
    id,
    name,
    logo: 'anthropic',
    installed: true,
    login: 'browser',
    active: 'default',
    chosen: 'default',
    accounts: [{ id: 'default', builtIn: true, signedIn, limits: [], standing: 'ready' }],
    models: [{ id: model, name: model, default: true, efforts: ['high'] }],
  }) as Agent

let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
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
// The agents store draws the agents' marks (a lazy import) before it takes their state.
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
  })

// First start from nothing (w17-firstrun): every agent signed out, and the chat box said
// "Opus 5.5 runs on Claude Code, which you're not signed in to. Pick another model to send."
// while its model picker had no model to pick.
describe('a new chat box when no agent is signed in', () => {
  it('points at Settings › Agents instead of another model', async () => {
    await act(async () => root.render(<Composer />))
    await tell({
      type: 'agents.state',
      complete: true,
      agents: [
        agent('claude-code', 'Claude Code', false, 'Opus 5.5'),
        agent('codex', 'Codex', false, 'GPT 6'),
      ],
    })
    await flush()
    await vi.waitFor(async () => {
      await settle()
      expect(notes().length).toBe(1)
    })
    expect(notes()).toEqual([
      'Opus 5.5 runs on Claude Code, which you’re not signed in to. Sign in to it in Settings › Accounts to send.Sign in',
    ])
    expect(host.textContent).not.toContain('Pick another model')
  })

  it('still offers another model while some other agent can take the chat', async () => {
    localStorage.setItem('yolren.model', 'claude-code:Opus 5.5')
    await act(async () => root.render(<Composer />))
    await tell({
      type: 'agents.state',
      complete: true,
      agents: [
        agent('claude-code', 'Claude Code', false, 'Opus 5.5'),
        agent('codex', 'Codex', true, 'GPT 6'),
      ],
    })
    await flush()
    await settle()
    expect(notes().join(' ')).not.toContain('Settings › Agents')
  })
})

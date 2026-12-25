// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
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
const { onSettingsAsk } = await import('../../settingsAsk')

const tell = async (message: unknown) => {
  await act(async () => {
    for (const listener of heard) listener(message)
    // The agents store draws the agents' marks before it takes their state.
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}

const agent = (signedIn: boolean | null, installed = true) =>
  ({
    id: 'claude',
    name: 'Claude Code',
    logo: 'anthropic',
    installed,
    active: 'default',
    chosen: 'default',
    accounts: [{ id: 'default', builtIn: true, signedIn, limits: [], standing: 'unknown' }],
    models: installed && signedIn ? [{ id: 'opus', name: 'Opus', default: true, efforts: [] }] : [],
  }) as Agent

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

async function typeAndEnter(text: string) {
  const field = host.querySelector<HTMLElement>('[contenteditable]')!
  await act(async () => {
    field.textContent = text
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await flush()
  return field
}

// QA round 10, bug 2: with no agent installed, Enter on New chat did nothing and said nothing.
describe('the new chat box when no agent can take a chat', () => {
  it('says why once the roster is in, and sends nothing', async () => {
    await act(async () => root.render(<Composer />))
    await tell({ type: 'agents.state', complete: false, agents: [] })
    await flush()
    // Still looking for agents: nothing to say yet.
    expect(notes()).toEqual([])
    await tell({ type: 'agents.state', complete: true, agents: [agent(null, false)] })
    await flush()
    expect(notes()).toEqual(['No agent is set up yet.Set up an agent'])
    const asked: string[] = []
    const stop = onSettingsAsk((section) => asked.push(section))
    await act(async () => host.querySelector<HTMLElement>('.yl-chat__note button')!.click())
    stop()
    expect(asked).toEqual(['agents'])
    const field = await typeAndEnter('hello')
    expect(sent.filter((one) => one.type === 'chat.send')).toEqual([])
    expect(field.textContent).toBe('hello')
  })

  // The packaged run with no agent CLI at all (qa10c r2nocli): the agents may read as
  // installed with an unknown sign-in, but none lists a model, so none can take the message.
  it('says why also when agents read as installed but none lists a model', async () => {
    await act(async () => root.render(<Composer />))
    await tell({ type: 'agents.state', complete: true, agents: [agent(null, true)] })
    await flush()
    expect(notes()).toEqual(['No agent is set up yet.Set up an agent'])
  })

  it('says nothing once an agent can take it', async () => {
    await act(async () => root.render(<Composer />))
    await tell({ type: 'agents.state', complete: true, agents: [agent(true)] })
    await flush()
    expect(notes()).toEqual([])
  })
})

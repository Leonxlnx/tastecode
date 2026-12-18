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

const account = { id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }
const agent = {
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
const realExec = document.execCommand

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  // happy-dom has no editing commands: insertText puts the words at the end of the focused field.
  document.execCommand = ((command: string, _ui: boolean, text?: string) => {
    const field = document.activeElement as HTMLElement | null
    if (command !== 'insertText' || !field) return false
    field.append(document.createTextNode(text ?? ''))
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return true
  }) as typeof document.execCommand
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.execCommand = realExec
})

const draw = async () => {
  await act(async () => root.render(<Composer chat={summary} info={info} />))
  await act(async () => {
    for (const listener of heard)
      listener({ type: 'agents.state', complete: true, agents: [agent] })
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
  })
}
const field = () => host.querySelector<HTMLElement>('.yl-chat__field')!
const press = async (key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => {
    field().dispatchEvent(event)
  })
  return event
}

const typeIn = async (words: string) => {
  await act(async () => {
    field().focus()
    field().append(document.createTextNode(words))
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const modelButton = () => host.querySelector<HTMLElement>('[aria-label^="Model:"]')!

describe('/model in the chat box', () => {
  it('opens the model picker when no model is named', async () => {
    await draw()
    expect(modelButton().getAttribute('aria-expanded')).toBeNull()
    await typeIn('/model ')
    await press('Enter')
    expect(modelButton().getAttribute('aria-expanded')).toBe('true')
    // The command is spent: nothing is left in the box.
    expect(field().textContent).toBe('')
  })

  it('leaves the picker shut when a model is named', async () => {
    await draw()
    await typeIn('/model opus')
    await press('Enter')
    expect(modelButton().getAttribute('aria-expanded')).toBeNull()
  })
})

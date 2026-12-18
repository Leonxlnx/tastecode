// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The host the window's stores listen to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string; [key: string]: unknown }[])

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
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}

const claude = {
  id: 'claude',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'opus', name: 'Opus', default: true, efforts: ['high'] }],
} as Agent

const summary: ChatSummary = {
  id: 'chat-1',
  title: 'Goals',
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

/** Types a goal into the chat box and presses Enter; answers with the words that went out. */
async function sendGoal(text: string) {
  await act(async () => root.render(<Composer chat={summary} info={info} />))
  await tell({ type: 'agents.state', complete: true, agents: [claude] })
  const field = host.querySelector<HTMLElement>('[contenteditable]')!
  await act(async () => {
    field.textContent = text
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await flush()
  const turns = sent.filter((message) => message.type === 'chat.send')
  expect(turns).toHaveLength(1)
  return (turns[0]!.parts as { text: string }[])[0]!.text
}

describe('/goal', () => {
  it('ends the goal with a full stop', async () => {
    expect(await sendGoal('/goal ship the landing page')).toBe(
      "My goal for this chat: ship the landing page. Work toward it, and tell me when it's reached.",
    )
  })

  it('adds no second full stop when the goal already ends in one', async () => {
    expect(await sendGoal('/goal ship the landing page.')).toBe(
      "My goal for this chat: ship the landing page. Work toward it, and tell me when it's reached.",
    )
  })

  it('keeps a question or exclamation mark as the goal’s end', async () => {
    expect(await sendGoal('/goal make it fast!')).toBe(
      "My goal for this chat: make it fast! Work toward it, and tell me when it's reached.",
    )
  })
})

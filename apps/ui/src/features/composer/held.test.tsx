// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act, useRef, useState } from 'react'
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
const { useHeldSend } = await import('./held')

const tell = async (message: unknown) => {
  await act(async () => {
    for (const listener of heard) listener(message)
    // The agents store draws the agents' marks before it takes their state.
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
  title: 'Links and file names',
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

/** Types into the chat box and presses Enter, as a person does. */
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

const turns = () => sent.filter((message) => message.type === 'chat.send')

describe('a message sent before the agents have answered (the first seconds after start)', () => {
  it('goes as soon as the chat’s agent is known, and only once', async () => {
    await act(async () => root.render(<Composer chat={summary} info={info} />))
    // Start-up: the roster isn't in yet, so the box can't send.
    await tell({ type: 'agents.state', complete: false, agents: [] })
    const field = await typeAndEnter('links please')
    expect(turns()).toEqual([])
    // The words stay in the box while they wait.
    expect(field.textContent).toBe('links please')

    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await flush()
    expect(turns()).toHaveLength(1)
    expect(turns()[0]).toMatchObject({
      chat: 'chat-1',
      parts: [{ text: 'links please' }],
      setup: { agent: 'claude', model: 'opus' },
    })
    expect(field.textContent).toBe('')

    // Later news of the agents sends nothing more.
    await tell({ type: 'agents.state', complete: true, agents: [claude] })
    await flush()
    expect(turns()).toHaveLength(1)
  })

  it('in a chat, waits for the chat itself, so it goes with the chat’s own model', async () => {
    // A fresh window: the agents store starts without a roster again.
    vi.resetModules()
    heard.clear()
    const Fresh = (await import('../../Composer')).Composer
    const codex = {
      ...claude,
      id: 'codex',
      name: 'Codex',
      models: [{ id: 'gpt', name: 'GPT', default: true, efforts: ['high'] }],
    } as Agent
    await act(async () => root.render(<Fresh chat={summary} info={null} />))
    await tell({ type: 'agents.state', complete: false, agents: [] })
    await typeAndEnter('links please')
    // The roster is in, but the chat isn't read yet: a new chat's model (Codex's) is no answer.
    await tell({ type: 'agents.state', complete: true, agents: [codex, claude] })
    await flush()
    expect(turns()).toEqual([])

    await act(async () => root.render(<Fresh chat={summary} info={info} />))
    await flush()
    expect(turns()).toHaveLength(1)
    expect(turns()[0]).toMatchObject({ setup: { agent: 'claude', model: 'opus' } })
  })
})

/** A box as Composer uses the hook: its form sends when it can, holds when it can't yet. */
function Box({
  ready,
  settled,
  onSend,
  failed = false,
}: {
  ready: boolean
  settled: boolean
  onSend: () => void
  failed?: boolean
}) {
  const form = useRef<HTMLFormElement>(null)
  const [text, setText] = useState('hi')
  const parts = text ? [{ text }] : []
  const { hold, unsent } = useHeldSend({ parts, ready, settled, form, failed })
  return (
    <form
      ref={form}
      data-unsent={unsent || undefined}
      onSubmit={(e) => {
        e.preventDefault()
        if (!ready) return hold(parts)
        onSend()
      }}
    >
      <input value={text} onChange={(e) => setText(e.target.value)} />
    </form>
  )
}

describe('holding a send', () => {
  const submit = () => act(async () => host.querySelector('form')!.requestSubmit())
  const unsent = () => host.querySelector('form')!.hasAttribute('data-unsent')

  it('holds nothing while the server could not start, and says the words were not sent', async () => {
    const onSend = vi.fn()
    await act(async () => root.render(<Box ready={false} settled={false} failed onSend={onSend} />))
    await submit()
    expect(unsent()).toBe(true)
    expect(host.querySelector('input')!.value).toBe('hi')
    // The server comes back: nothing goes by itself, the words stay, and the note goes.
    await act(async () => root.render(<Box ready settled onSend={onSend} />))
    expect(onSend).not.toHaveBeenCalled()
    expect(unsent()).toBe(false)
    expect(host.querySelector('input')!.value).toBe('hi')
  })

  it('ends a hold made before the server failed without sending it', async () => {
    const onSend = vi.fn()
    await act(async () => root.render(<Box ready={false} settled={false} onSend={onSend} />))
    await submit()
    expect(unsent()).toBe(false)
    await act(async () => root.render(<Box ready={false} settled={false} failed onSend={onSend} />))
    expect(unsent()).toBe(true)
    await act(async () => root.render(<Box ready settled onSend={onSend} />))
    expect(onSend).not.toHaveBeenCalled()
  })

  it('sends a held press once, as soon as the box can send', async () => {
    const onSend = vi.fn()
    await act(async () => root.render(<Box ready={false} settled={false} onSend={onSend} />))
    await submit()
    expect(onSend).not.toHaveBeenCalled()
    await act(async () => root.render(<Box ready settled={false} onSend={onSend} />))
    expect(onSend).toHaveBeenCalledTimes(1)
    await act(async () => root.render(<Box ready settled onSend={onSend} />))
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('lets go without sending when the words change while they wait', async () => {
    const onSend = vi.fn()
    await act(async () => root.render(<Box ready={false} settled={false} onSend={onSend} />))
    await submit()
    await act(async () => {
      const input = host.querySelector('input')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'hi there',
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => root.render(<Box ready settled onSend={onSend} />))
    expect(onSend).not.toHaveBeenCalled()
  })

  it('lets go without sending when the roster is in and the box still can’t send', async () => {
    const onSend = vi.fn()
    await act(async () => root.render(<Box ready={false} settled={false} onSend={onSend} />))
    await submit()
    await act(async () => root.render(<Box ready={false} settled onSend={onSend} />))
    // A later change that makes it sendable doesn't send the old press.
    await act(async () => root.render(<Box ready settled onSend={onSend} />))
    expect(onSend).not.toHaveBeenCalled()
  })

  it('holds nothing once the roster is in', async () => {
    const onSend = vi.fn()
    await act(async () => root.render(<Box ready={false} settled onSend={onSend} />))
    await submit()
    await act(async () => root.render(<Box ready settled onSend={onSend} />))
    expect(onSend).not.toHaveBeenCalled()
  })
})

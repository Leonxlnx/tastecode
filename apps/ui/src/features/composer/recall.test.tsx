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
vi.mock('../../chat/store', async (original) => ({
  ...(await original<typeof import('../../chat/store')>()),
  lastSaid: () => 'fix the header',
}))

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

describe('Arrow Up and Escape in an empty chat box', () => {
  it('puts the last prompt back, and Escape takes it out again without going further', async () => {
    await draw()
    field().focus()
    await press('ArrowUp')
    expect(field().textContent).toBe('fix the header')
    const escape = await press('Escape')
    expect(field().textContent).toBe('')
    // Spent on the box: the chat's own Escape (stop the turn) leaves it alone.
    expect(escape.defaultPrevented).toBe(true)
  })

  it('leaves words that were changed after Arrow Up, and their Escape, alone', async () => {
    await draw()
    field().focus()
    await press('ArrowUp')
    field().append(document.createTextNode(' please'))
    const escape = await press('Escape')
    expect(field().textContent).toBe('fix the header please')
    expect(escape.defaultPrevented).toBe(false)
  })
})

describe('Arrow Up in the empty box of New chat', () => {
  const drawNew = async (chats: boolean) => {
    await act(async () =>
      root.render(
        <div className="nd-body">
          <Composer />
          <div className="f-home">
            {chats && <button data-home-item="" data-nearest="" data-chat="a" />}
          </div>
        </div>,
      ),
    )
    field().focus()
  }
  const chat = () => host.querySelector<HTMLElement>('[data-chat]')!

  it('goes to the chat over the box, and leaves a written one alone', async () => {
    await drawNew(true)
    chat().getClientRects = () => [{}] as unknown as DOMRectList
    field().append(document.createTextNode('half a thought'))
    await press('ArrowUp')
    expect(document.activeElement).toBe(field())
    field().textContent = ''
    const up = await press('ArrowUp')
    expect(up.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(chat())
    expect(field().textContent).toBe('')
  })

  it('puts the last prompt back where the page has no chat to go to', async () => {
    await drawNew(false)
    await press('ArrowUp')
    expect(field().textContent).toBe('fix the header')
  })
})

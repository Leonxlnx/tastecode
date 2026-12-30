// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string }[])

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: { type: string }) => void sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))
// happy-dom's selection can't be extended by characters.
vi.mock('../../message', async (original) => ({
  ...(await original<typeof import('../../message')>()),
  selectBefore: (count: number) => {
    const words = document.querySelector('.yl-chat__field')!.lastChild as Text
    getSelection()!.setBaseAndExtent(words, words.length - count, words, words.length)
  },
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
const commands: string[] = []

beforeEach(() => {
  Element.prototype.animate ??= (() => ({
    cancel: () => {},
    finished: Promise.resolve(),
  })) as unknown as typeof Element.prototype.animate
  host = document.createElement('div')
  // Where the menu is drawn.
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
  // happy-dom has no editing commands. As Chromium's: over what is selected, insertText line by
  // line with an event for each, insertHTML in one step.
  commands.length = 0
  document.execCommand = ((command: string, _ui: boolean, text = '') => {
    const field = document.activeElement as HTMLElement | null
    if (!field || !['insertText', 'insertHTML'].includes(command)) return false
    commands.push(command)
    const range = getSelection()!.getRangeAt(0)
    range.deleteContents()
    const holder = document.createElement('div')
    if (command === 'insertHTML') holder.innerHTML = text
    const pieces = command === 'insertHTML' ? [holder.textContent] : text.split(/(\n)/)
    for (const piece of pieces) {
      range.insertNode(document.createTextNode(piece))
      range.collapse(false)
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: command }))
    }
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

describe('a saved prompt', () => {
  const TEXT = 'Review the diff.\nList what needs a fix.'
  const type = async (text: string) => {
    await act(async () => {
      field().focus()
      field().textContent = text
      field().dispatchEvent(new InputEvent('input', { bubbles: true }))
    })
  }
  const given = async (text = TEXT) => {
    await draw()
    await act(async () => {
      for (const listener of heard)
        listener({
          type: 'prompts.state',
          prompts: {
            known: true,
            available: true,
            list: [{ id: 'p1', name: 'Überblick der Änderungen', text }],
          },
        })
    })
  }

  it('goes into the box from the slash menu and is not sent', async () => {
    await given()
    await type('/über')
    expect(document.querySelector('.yl-slash__name')?.textContent).toBe('/Überblick-der-Änderungen')
    await press('Enter')
    expect(field().textContent).toBe(TEXT)
    expect(sent.some((message) => message.type === 'chat.send')).toBe(false)
  })

  it('goes in as one step, after the words before it, however many lines it has', async () => {
    const long = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}: <b> & keep it`).join('\n')
    await given(long)
    field().style.whiteSpace = 'pre-wrap'
    await type('First /über')
    // The caret stands after what was typed: that is how the menu knows the command.
    const words = field().lastChild as Text
    await act(async () => {
      getSelection()!.setBaseAndExtent(words, words.length, words, words.length)
      field().dispatchEvent(new InputEvent('input', { bubbles: true }))
    })
    Object.defineProperty(field(), 'scrollHeight', { value: 4000 })
    await press('Enter')
    expect(field().textContent).toBe(`First ${long}`)
    // You go on typing behind it: that is what the box shows.
    expect(field().scrollTop).toBe(4000)
    // Line by line took Chromium 5 seconds for 200 lines, with the window frozen.
    expect(commands).toEqual(['insertHTML'])
  })

  it('is not found by a word of its text, as a path would', async () => {
    await given()
    await type('/diff')
    expect(document.querySelector('.yl-slash__name')).toBeNull()
    await type('/')
    expect(document.querySelector('.yl-slash__name')).not.toBeNull()
  })
})

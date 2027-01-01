// @vitest-environment happy-dom
import type { Agent, ChatInfo, ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const said = vi.hoisted(() => ({ all: ['fix the header', 'and the footer', 'start here'] }))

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
  lastSaid: () => said.all[0],
  allSaid: () => said.all,
}))

const { Composer } = await import('../../Composer')
const { learn } = await import('./picks')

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
  Element.prototype.animate ??= function () {
    return { finished: Promise.resolve(), cancel() {} } as unknown as Animation
  }
  // happy-dom has no editing commands: insertText puts the words at the end of the focused field,
  // in place of what is selected in it.
  document.execCommand = ((command: string, _ui: boolean, text?: string) => {
    const field = document.activeElement as HTMLElement | null
    if (command !== 'insertText' || !field) return false
    const selected = getSelection()
    if (selected?.rangeCount && !selected.isCollapsed) field.replaceChildren()
    field.append(document.createTextNode(text ?? ''))
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return true
  }) as typeof document.execCommand
})

afterEach(async () => {
  said.all = ['fix the header', 'and the footer', 'start here']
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
    // Not the words the test before left in this chat's box.
    field().replaceChildren()
    field().dispatchEvent(new InputEvent('input', { bubbles: true }))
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

  it('goes further back with each Arrow Up, and forward again to an empty box', async () => {
    await draw()
    field().focus()
    for (const said of ['fix the header', 'and the footer', 'start here', 'start here']) {
      await press('ArrowUp')
      expect(field().textContent).toBe(said)
    }
    for (const said of ['and the footer', 'fix the header', '']) {
      await press('ArrowDown')
      expect(field().textContent).toBe(said)
    }
  })

  it('goes past a message that starts with a command', async () => {
    said.all = ['/review the header', 'and the footer']
    await draw()
    field().focus()
    for (const words of said.all) {
      await press('ArrowUp')
      expect(field().textContent).toBe(words)
    }
  })

  it('goes past a message that names a skill, drawn as a chip', async () => {
    said.all = ['make it a $pdf', 'and the footer']
    learn({
      cwd: '',
      agent: 'claude',
      kind: 'skills',
      items: [{ id: 'pdf', name: 'pdf', token: '$pdf', description: '', scope: 'Personal' }],
    })
    await draw()
    field().focus()
    await press('ArrowUp')
    expect(field().querySelector('.yl-inline')?.textContent).toBe('$pdf')
    await press('ArrowUp')
    expect(field().textContent).toBe('and the footer')
    await press('ArrowDown')
    expect(field().textContent!.trim()).toBe('make it a $pdf')
  })

  it('walks up the lines of a longer message before it goes further back', async () => {
    said.all = ['one\ntwo', 'and the footer']
    await draw()
    field().focus()
    await press('ArrowUp')
    expect(field().textContent).toBe('one\ntwo')
    getSelection()!.collapse(field().firstChild, 7)
    expect((await press('ArrowUp')).defaultPrevented).toBe(false)
    expect(field().textContent).toBe('one\ntwo')
    getSelection()!.collapse(field().firstChild, 2)
    await press('ArrowUp')
    expect(field().textContent).toBe('and the footer')
  })

  it('leaves your own words alone though they are the same as one put back before', async () => {
    await draw()
    field().focus()
    await press('ArrowUp')
    await act(async () => {
      field().replaceChildren()
      field().dispatchEvent(new InputEvent('input', { bubbles: true }))
      field().append(document.createTextNode('fix the header'))
      field().dispatchEvent(new InputEvent('input', { bubbles: true }))
    })
    await press('ArrowDown')
    expect(field().textContent).toBe('fix the header')
    await press('ArrowUp')
    expect(field().textContent).toBe('fix the header')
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

describe('Arrow Up in New chat', () => {
  it('only recalls the last prompt when the field is empty and keeps focus there', async () => {
    await act(async () => root.render(<Composer />))
    field().focus()
    field().append(document.createTextNode('half a thought'))
    await press('ArrowUp')
    expect(field().textContent).toBe('half a thought')
    field().textContent = ''
    await press('ArrowUp')
    expect(document.activeElement).toBe(field())
    expect(field().textContent).toBe('fix the header')
  })
})

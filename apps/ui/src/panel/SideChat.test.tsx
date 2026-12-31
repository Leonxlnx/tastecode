// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The host the window's stores listen to: what it hears is handed to it here. */
const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string; chat?: string }[])

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string; chat?: string }) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))
// Rows glide with the Web Animations API, which the test page lacks.
vi.mock('../flip', async (original) => ({
  ...(await original<typeof import('../flip')>()),
  play: () => {},
}))

const { bringSideChat, SideChatPane } = await import('./SideChat')
const { sidesInPanel } = await import('../features/sidechat/shown')

const tell = async (message: unknown) => {
  await act(async () => {
    for (const listener of heard) listener(message)
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}

const agent = (id: string, name: string, model: { id: string; name: string }, signedIn: boolean) =>
  ({
    id,
    name,
    installed: true,
    active: 'default',
    chosen: 'default',
    accounts: [{ id: 'default', builtIn: true, signedIn, limits: [], standing: 'ready' }],
    models: [{ ...model, default: true, efforts: ['low', 'high'] }],
  }) as Agent

const roster = (claudeSignedIn: boolean, codexSignedIn: boolean) => ({
  type: 'agents.state',
  complete: true,
  agents: [
    agent('claude', 'Claude Code', { id: 'opus', name: 'Opus' }, claudeSignedIn),
    agent('codex', 'Codex', { id: 'gpt', name: 'GPT' }, codexSignedIn),
  ],
})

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

const field = () => host.querySelector<HTMLTextAreaElement>('.yl-side__field')!
/** Not the words on their way out. */
const why = () =>
  host.querySelector(':not([inert]) > * > [role="status"].yl-side__failed')?.textContent ?? ''
async function ask(words: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field(),
      words,
    )
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () =>
    field().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    ),
  )
}
const asked = () => sent.findLast((one) => one.type === 'chat.send')!.chat!

describe('a side chat brought up by its note', () => {
  it('takes the place of the one in the panel, and the box keeps what is typed', async () => {
    const chat = (id: string, title: string) => ({
      id,
      title,
      kind: 'side',
      state: 'idle',
      agent: 'codex',
      cwd: '',
      created: 1,
      updated: 1,
      unread: false,
    })
    const rows = [chat('one', 'Which files?'), chat('two', 'Who calls it?')]
    await tell({ type: 'chat.list', chats: rows })
    await act(async () => root.render(<SideChatPane active close={() => {}} />))
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field(),
        'half a question',
      )
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect([...sidesInPanel()]).toEqual([])
    await act(async () => bringSideChat('two'))
    expect([...sidesInPanel()]).toEqual(['two'])
    expect(field().value).toBe('half a question')
    await act(async () => root.render(<SideChatPane active={false} close={() => {}} />))
    expect([...sidesInPanel()]).toEqual([])
  })
})

describe('a question that could not be sent', () => {
  beforeEach(async () => {
    sent.length = 0
    await tell(roster(true, true))
    await act(async () => root.render(<SideChatPane active close={() => {}} />))
  })

  it('is in the box again when the side chat did not start, and says why', async () => {
    await ask('what does this do?')
    expect(field().value).toBe('')
    const chat = asked()
    const parts = [{ text: 'what does this do?' }]
    await tell({ type: 'chat.draft', chat, parts, why: 'Not sent.', gone: true, kind: 'side' })
    await tell({ type: 'chat.history', chat, items: [], info: null, missing: true })
    expect(field().value).toBe('what does this do?')
    expect(why()).toBe('Not sent.')
    await ask('and this?')
    expect(why()).toBe('')
  })

  it('follows its rows from the first question on, not the greeting that is leaving', async () => {
    const watched = new Set<Element>()
    class Watch {
      private own = new Set<Element>()
      observe(el: Element) {
        this.own.add(el)
        watched.add(el)
      }
      unobserve() {}
      disconnect() {
        for (const el of this.own) watched.delete(el)
      }
    }
    vi.stubGlobal('ResizeObserver', Watch)
    try {
      await ask('what does this do?')
      const items = [{ id: 'q', kind: 'user', parts: [{ text: 'what does this do?' }] }]
      const info = { setup: {}, tasks: [] }
      await tell({ type: 'chat.history', chat: asked(), items, info })
      expect(host.querySelector('.yl-side__rows')).not.toBeNull()
      expect(watched).toContain(host.querySelector('.yl-side__rows'))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('goes after what was typed since, and out again when it was taken after all', async () => {
    await ask('first')
    const chat = asked()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field(),
        'typed',
      )
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await tell({ type: 'chat.draft', chat, parts: [{ text: 'first' }], why: 'Lost.', item: 'i1' })
    expect(field().value).toBe('typed\n\nfirst')
    await tell({ type: 'chat.draftSent', chat, item: 'i1' })
    expect(field().value).toBe('typed')
  })
})

/** A side chat in the host's list. */
const listed = (id: string, title: string, state = 'idle') => ({
  id,
  title,
  state,
  kind: 'side',
  cwd: 'E:/work/app',
  updated: Date.now(),
})
const tool = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)

describe('what a side chat answers at once', () => {
  beforeEach(() => {
    sent.length = 0
  })

  it('says why nothing is sent with no agent to send it to, and keeps the words', async () => {
    await tell(roster(false, false))
    await act(async () => root.render(<SideChatPane active close={() => {}} />))
    await ask('what does this do?')
    expect(sent.some((one) => one.type === 'chat.send')).toBe(false)
    expect(field().value).toBe('what does this do?')
    expect(why()).toBe('No agent is set up yet. Add one in Settings › Agents.')
  })

  it('can be stopped with words in the box', async () => {
    await tell(roster(true, true))
    await act(async () => root.render(<SideChatPane active close={() => {}} />))
    await ask('first')
    await ask('and then?')
    expect(field().value).toBe('and then?')
    expect(tool('Stop')).not.toBeNull()
    expect(tool('Send')).toBeNull()
  })

  it('brings a deleted one back with Undo, and deletes it once the time is up', async () => {
    vi.useFakeTimers()
    try {
      await tell(roster(true, true))
      await tell({ type: 'chat.list', chats: [listed('s1', 'One'), listed('s2', 'Two')] })
      await act(async () => root.render(<SideChatPane active close={() => {}} />))
      const rows = () =>
        // The chats the tests before this one started are still listed.
        [...host.querySelectorAll('.yl-hist__title')]
          .map((row) => row.textContent)
          .filter((title) => title === 'One' || title === 'Two')
          .sort()
      const undo = () => host.querySelector<HTMLElement>('.yl-side__gone button')
      const deleted = () => sent.filter((one) => one.type === 'chat.delete').map((one) => one.chat)
      expect(rows()).toEqual(['One', 'Two'])
      await act(async () => tool('Delete “One”')!.click())
      expect(rows()).toEqual(['Two'])
      await act(async () => undo()!.click())
      expect(rows()).toEqual(['One', 'Two'])
      await act(async () => vi.advanceTimersByTime(20_000))
      expect(deleted()).toEqual([])
      await act(async () => tool('Delete “One”')!.click())
      await act(async () => vi.advanceTimersByTime(20_000))
      expect(deleted()).toEqual(['s1'])
      expect(undo()).toBeNull()
      expect(rows()).toEqual(['Two'])
    } finally {
      vi.useRealTimers()
    }
  })
})

it('has each day once: one whose helpers go on since yesterday is today’s', async () => {
  const old = (id: string, title: string, days: number, more = {}) => ({
    ...listed(id, title),
    updated: Date.now() - days * 24 * 60 * 60_000,
    ...more,
  })
  await tell(roster(true, true))
  await tell({
    type: 'chat.list',
    chats: [
      listed('d1', 'Just now'),
      old('d2', 'Goes on', 1, { background: { agents: 1, commands: 0, since: 1, busy: true } }),
      old('d3', 'Of yesterday', 1),
    ],
  })
  await act(async () => root.render(<SideChatPane active close={() => {}} />))
  const days = [...host.querySelectorAll('.yl-side__group')].map((day) => day.textContent)
  expect(days).toEqual([...new Set(days)])
  expect(days.slice(0, 2)).toEqual(['Today', 'Yesterday'])
  const row = [...host.querySelectorAll('.yl-hist__title')].find(
    (title) => title.textContent === 'Goes on',
  )!
  expect(row.closest('button')!.parentElement!.textContent).toContain('now')
})

const shownModel = () => host.querySelector('.yl-side__model')?.textContent

describe('the side chat’s model', () => {
  it('with none picked, follows the agents’ default as sign-ins change, as a side chat opened now would show', async () => {
    await tell(roster(true, true))
    await act(async () => root.render(<SideChatPane active close={() => {}} />))
    expect(shownModel()).toBe('Opus')

    // Claude Code is signed out; Codex is the agent a side chat can run on now.
    await tell(roster(false, true))
    expect(shownModel()).toBe('GPT')

    // A side chat opened now (a popped-out window) shows the same.
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(<SideChatPane active close={() => {}} windowed />))
    expect(shownModel()).toBe('GPT')
  })

  it('keeps a model you picked when the default moves to another agent', async () => {
    await tell(roster(true, true))
    const { modelById } = await import('../models')
    // Opus, Claude Code's default, picked in the side chat's picker.
    localStorage.setItem('yolren.sidechat.model', modelById('').id)
    await act(async () => root.render(<SideChatPane active close={() => {}} />))
    expect(shownModel()).toBe('Opus')
    // Codex comes first now: its model is the default, the pick stays.
    const [claude, codex] = roster(true, true).agents
    await tell({ type: 'agents.state', complete: true, agents: [codex, claude] })
    expect(modelById('').name).toBe('GPT')
    expect(shownModel()).toBe('Opus')
  })
})

it('says that a side chat is being read, why it could not be, and that it is empty', async () => {
  const chat = { id: 's1', title: 'Aside', cwd: '', agent: 'codex', created: 0, updated: 0 }
  const list = (state: 'idle' | 'running') =>
    tell({ type: 'chat.list', chats: [{ ...chat, state, unread: false, kind: 'side' }] })
  await list('idle')
  localStorage.setItem(
    'yolren.sidechat.out',
    JSON.stringify({ thread: 's1', draft: '', at: Date.now() }),
  )
  await act(async () => root.render(<SideChatPane active close={() => {}} windowed />))
  const said = () => host.querySelector('.yl-side__rows')!.textContent
  expect(said()).toBe('Reading this chat…')
  // An agent at work says so itself.
  await list('running')
  expect(said()).not.toContain('Reading')
  await list('idle')
  await tell({
    type: 'chat.history',
    chat: 's1',
    items: [{ id: 'note:load', kind: 'notice', text: 'This chat could not be read' }],
    info: { setup: {}, tasks: [] },
    failed: 'The saved session file is damaged.',
  })
  // Once, with a way to try again.
  expect(said()).toBe('This chat couldn’t be readThe saved session file is damaged.Try again')
  await tell({ type: 'chat.history', chat: 's1', items: [], info: { setup: {}, tasks: [] } })
  expect(said()).toBe('No messages in this chat')
})

describe('the typing', () => {
  const shown = (props: { active: boolean; chosen?: boolean }) =>
    act(async () => root.render(<SideChatPane {...props} close={() => {}} />))
  let box: HTMLTextAreaElement
  beforeEach(async () => {
    // The box of the chat it stands beside.
    box = document.createElement('textarea')
    document.body.append(box)
    await tell(roster(true, true))
  })
  afterEach(() => box.remove())

  it('stays in the chat’s own box where the side chat came along with its tab', async () => {
    await shown({ active: false, chosen: false })
    box.focus()
    await shown({ active: true, chosen: false })
    expect(document.activeElement).toBe(box)
  })

  it('goes to the side chat the person brought up, and to its history and back', async () => {
    await shown({ active: false })
    box.focus()
    await shown({ active: true })
    expect(document.activeElement).toBe(field())
    await shown({ active: true, chosen: false })
    box.focus()
    const press = (label: string) =>
      act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click())
    await press('History')
    await press('Back to the chat')
    expect(document.activeElement).toBe(field())
  })
})

describe('as it was left', () => {
  const beside = (chat: string | null) =>
    act(async () => root.render(<SideChatPane active chat={chat} close={() => {}} />))
  /** The app closes: nothing is taken down, the page is just gone. The next one starts anew. */
  const restart = async () => {
    const kept = localStorage.getItem('yolren.sidechat.up')
    await act(async () => root.unmount())
    if (kept) localStorage.setItem('yolren.sidechat.up', kept)
    root = createRoot(host)
  }
  const type = (words: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      set.call(field(), words)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
  beforeEach(async () => {
    await tell(roster(true, true))
    await tell({ type: 'chat.list', chats: [listed('s1', 'Aside'), listed('s2', 'Another')] })
  })

  it('has its chat and what was typed there after a restart', async () => {
    await beside('c1')
    await act(async () =>
      [...host.querySelectorAll<HTMLElement>('.yl-hist__title')]
        .find((row) => row.textContent === 'Aside')!
        .closest('button')!
        .click(),
    )
    await type('and why')
    // Another tab comes to the front: it is told no chat then.
    await act(async () => root.render(<SideChatPane active={false} close={() => {}} />))
    await restart()
    await beside('c1')
    expect(host.querySelector('.yl-side__title')?.textContent).toBe('Aside')
    expect(host.querySelector('.yl-side__start')).toBeNull()
    expect(field().value).toBe('and why')
  })

  it('leaves a second side chat to itself, beside the same chat and in another New chat', async () => {
    const other = document.createElement('div')
    document.body.append(other)
    let second = createRoot(other)
    const first = (chat: string | null) =>
      act(async () =>
        root.render(<SideChatPane active chat={chat} place="t1 chat" close={() => {}} />),
      )
    const add = (chat: string | null, place: string) =>
      act(async () =>
        second.render(<SideChatPane active chat={chat} place={place} close={() => {}} />),
      )
    const words = () => other.querySelector<HTMLTextAreaElement>('.yl-side__field')!.value
    try {
      await first('c1')
      await type('for the first')
      await add('c1', 't1 chat:2')
      expect(words()).toBe('')
      await act(async () => second.unmount())
      second = createRoot(other)
      // Closing the second leaves the first one's words where they are kept.
      await restart()
      await first('c1')
      expect(field().value).toBe('for the first')
      // A tab without a chat has nothing to be told apart by.
      await first(null)
      await add(null, 't2 chat')
      expect(words()).toBe('')
      await act(async () => second.unmount())
      second = createRoot(other)
      await restart()
      await first(null)
      expect(field().value).toBe('for the first')
    } finally {
      await act(async () => second.unmount())
      other.remove()
    }
  })

  it('starts fresh beside another chat, and once its tab was closed', async () => {
    await beside('c1')
    await type('for the first')
    await restart()
    await beside('c2')
    expect(field().value).toBe('')
    await act(async () => root.unmount())
    root = createRoot(host)
    await beside('c1')
    expect(field().value).toBe('for the first')
    // Closed by the person: nothing of it comes back.
    await act(async () => root.unmount())
    root = createRoot(host)
    await beside('c1')
    expect(field().value).toBe('')
  })
})

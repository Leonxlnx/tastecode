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

const { SideChatPane } = await import('./SideChat')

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

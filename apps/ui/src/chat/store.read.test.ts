// @vitest-environment happy-dom
import type { ChatSummary, ClientMessage, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sent: ClientMessage[] = []
let hear: (message: HostMessage) => void = () => {}

vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    on: (listener: (message: HostMessage) => void) => {
      hear = listener
      return () => {}
    },
    send: (message: ClientMessage) => sent.push(message),
  },
  request: vi.fn(),
}))

const chat = (id: string, unread: boolean) =>
  ({ id, title: id, unread, state: 'idle' }) as unknown as ChatSummary
const list = (...chats: ChatSummary[]) => hear({ type: 'chat.list', chats } as HostMessage)
const reads = () => sent.filter((message) => message.type === 'chat.read')

let focused = false
const added: [string, EventListenerOrEventListenerObject][] = []

beforeEach(() => {
  vi.resetModules()
  sent.length = 0
  focused = false
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    added.push([type, listener])
    add(type, listener, options)
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  // Each test imports the store afresh: the earlier copy's window listeners go with it.
  for (const [type, listener] of added.splice(0)) window.removeEventListener(type, listener)
})

describe('a chat counts as read', () => {
  it('when it is opened while the window has no focus', async () => {
    const store = await import('./store')
    list(chat('a', false), chat('b', true))
    store.setCurrentChat('b')
    expect(reads()).toEqual([{ type: 'chat.read', chat: 'b', unread: false }])
  })

  it('when the chat put back at start is opened before the list knows it, without focus', async () => {
    const store = await import('./store')
    store.setCurrentChat('b')
    expect(reads()).toEqual([])
    list(chat('b', true))
    expect(reads()).toEqual([{ type: 'chat.read', chat: 'b', unread: false }])
  })

  it('not when a turn ends in the open chat while the window has no focus, until the focus comes back', async () => {
    const store = await import('./store')
    list(chat('b', false))
    store.setCurrentChat('b')
    list(chat('b', true))
    expect(reads()).toEqual([])
    focused = true
    window.dispatchEvent(new Event('focus'))
    expect(reads()).toEqual([{ type: 'chat.read', chat: 'b', unread: false }])
  })

  it('not while Settings or the full right panel lies over it, until that goes', async () => {
    const store = await import('./store')
    focused = true
    list(chat('b', false))
    store.setCurrentChat('b')
    store.setChatCovered('settings')
    list(chat('b', true))
    expect(reads()).toEqual([])
    store.setChatCovered(null)
    expect(reads()).toEqual([{ type: 'chat.read', chat: 'b', unread: false }])
  })

  it('when the list changes while the window has the focus', async () => {
    const store = await import('./store')
    focused = true
    list(chat('b', false))
    store.setCurrentChat('b')
    list(chat('b', true))
    expect(reads()).toEqual([{ type: 'chat.read', chat: 'b', unread: false }])
  })
})

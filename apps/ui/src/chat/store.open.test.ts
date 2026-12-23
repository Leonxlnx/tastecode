// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import type { ChatInfo, ChatItem, ClientMessage, HostMessage } from '@yolren/contracts'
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

const info = (more: Partial<ChatInfo> = {}) => ({ older: false, ...more }) as ChatInfo
const answer = (id: string): ChatItem => ({ id, kind: 'text', text: id })
const history = (chat: string, items: ChatItem[], more: Record<string, unknown> = {}) =>
  hear({ type: 'chat.history', chat, items, info: info(), ...more } as HostMessage)

const QUEUED: ChatItem = { id: 'q', kind: 'user', at: 0, parts: [{ text: 'next' }], queued: true }

beforeEach(() => {
  vi.resetModules()
  sent.length = 0
})
afterEach(() => {
  vi.useRealTimers()
})

describe('openChat', () => {
  it('asks again for a chat that could not be read, and only for that one', async () => {
    const store = await import('./store')
    const opened = () => sent.filter((message) => message.type === 'chat.open')
    store.openChat('a')
    history('a', [answer('note:load')], { failed: 'The database is locked.' })
    store.openChat('a')
    expect(opened()).toHaveLength(2)
    // One request at a time.
    store.openChat('a')
    expect(opened()).toHaveLength(2)
    history('a', [answer('m1')])
    store.openChat('a')
    expect(opened()).toHaveLength(2)
  })
})

describe('a message sent again in its place', () => {
  it('keeps what was attached in sight, and shows the new words of an edited one', async () => {
    const store = await import('./store')
    const setup = {} as Parameters<typeof store.sendMessage>[2]
    const parts = [{ image: 'a.png', path: '/s/a.png' }, { text: 'Look' }]
    store.openChat('a')
    history('a', [
      { id: 'u1', kind: 'user', at: 0, parts: [{ text: 'Go' }] },
      answer('m1'),
      { id: 'u2', kind: 'user', at: 0, parts },
    ])
    const last = () => store.chatNow('a').data?.items.at(-1)
    const file = { name: 'a.png', path: '/s/a.png' }
    store.sendMessage('a', [{ file }, { text: 'Look' }], setup, undefined, 'u2')
    expect(last()).toMatchObject({ kind: 'user', parts })
    store.sendMessage('a', [{ text: 'Go on' }], setup, undefined, 'u1')
    expect(last()).toMatchObject({ kind: 'user', parts: [{ text: 'Go on' }] })
  })
})

describe('wholeChat', () => {
  it('says when the earlier turns did not come in time', async () => {
    vi.useFakeTimers()
    const store = await import('./store')
    store.openChat('a')
    history('a', [answer('m9')], { info: info({ older: true }) })
    const whole = store.wholeChat('a')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await whole).toMatchObject({ partial: true })
  })

  it('is whole once they came', async () => {
    const store = await import('./store')
    store.openChat('a')
    history('a', [answer('m9')], { info: info({ older: true }) })
    const whole = store.wholeChat('a')
    expect(sent.at(-1)).toEqual({ type: 'chat.older', chat: 'a', all: true })
    history('a', [answer('m1'), answer('m9')])
    expect(await whole).not.toHaveProperty('partial')
  })
})

describe('a chat left because the server kept stopping', () => {
  it('is let go of with a turn under way, and read again when it is opened', async () => {
    const store = await import('./store')
    act(() =>
      hear({
        type: 'chat.list',
        chats: [{ id: 'a', title: 'a', state: 'running', unread: false }],
      } as unknown as HostMessage),
    )
    act(() => store.setCurrentChat('a'))
    act(() => history('a', [answer('m1')]))
    const view = renderHook(() => store.useChat('a'))
    view.unmount()
    act(() => store.setCurrentChat(null))
    sent.length = 0
    act(() => store.leaveCrashedChat('a'))
    expect(sent).toEqual([{ type: 'chat.close', chat: 'a', crashed: true }])
    // What the engine still says about it is not for this window.
    act(() => history('a', [answer('late')]))
    expect(store.chatNow('a').data).toBeUndefined()
    // The pointer on its row reads it no more than a reconnect does.
    act(() =>
      hear({
        type: 'chat.list',
        chats: [{ id: 'a', title: 'a', state: 'idle', unread: false }],
      } as unknown as HostMessage),
    )
    sent.length = 0
    store.readAhead('a')
    expect(sent).toEqual([])
    act(() => store.setCurrentChat('a'))
    expect(sent.at(-1)).toEqual({ type: 'chat.open', chat: 'a' })
    act(() => history('a', [answer('m2')]))
    expect(store.chatNow('a').data?.items).toEqual([answer('m2')])
  })
})

describe('chats out of sight', () => {
  type Row = { id: string; state?: string }
  const list = (chats: Row[]) =>
    hear({
      type: 'chat.list',
      chats: chats.map((chat) => ({ title: chat.id, state: 'idle', unread: false, ...chat })),
    } as unknown as HostMessage)
  const ids = Array.from({ length: 13 }, (_, n) => `c${n}`)
  const closes = () => sent.flatMap((m) => (m.type === 'chat.close' ? [m.chat] : []))

  it('are let go of past the newest ten, the longest out of sight first, and read again', async () => {
    const store = await import('./store')
    act(() => list(ids.map((id) => ({ id, ...(id === 'c1' ? { state: 'running' } : {}) }))))
    // One after the other in a tab, as they are clicked in the list; c0 stays open beside it.
    const beside = renderHook(() => store.useChat('c0'))
    const tab = renderHook(({ id }) => store.useChat(id), { initialProps: { id: 'c0' } })
    for (const id of ids) {
      act(() => store.openChat(id))
      act(() => history(id, id === 'c2' ? [answer('m'), QUEUED] : [answer('m')]))
      tab.rerender({ id })
      await act(async () => {})
    }
    // Seen: c0 (beside) and c12 (the tab). c1 works and c2 has a message waiting: both stay.
    expect(closes()).toEqual(['c3'])
    expect(tab.result.current.items).toHaveLength(1)
    sent.length = 0
    // What the engine still says about it changes nothing here.
    act(() => history('c3', [answer('late')]))
    expect(store.chatNow('c3').data).toBeUndefined()
    act(() => store.openChat('c3'))
    expect(sent).toEqual([{ type: 'chat.open', chat: 'c3' }])
    act(() => history('c3', [answer('again')]))
    expect(store.chatNow('c3').data?.items).toEqual([answer('again')])
    // Read anew it counts as shown by itself; one that was only out of sight is told of.
    sent.length = 0
    tab.rerender({ id: 'c3' })
    expect(sent).toEqual([{ type: 'chat.shown', chat: 'c12', shown: false }])
    tab.unmount()
    beside.unmount()
  })

  it("keep their places whatever helpers' conversations were looked at", async () => {
    const store = await import('./store')
    act(() => list(ids.map((id) => ({ id }))))
    // As the Helpers tool reads them: sent by the engine under ids no list has.
    const talks = Array.from({ length: 12 }, (_, n) => `helper:c0:h${n}`)
    for (const id of talks) {
      const pane = renderHook(() => store.useChat(id))
      act(() => history(id, [answer('m')]))
      pane.unmount()
      await act(async () => {})
    }
    const tab = renderHook(({ id }) => store.useChat(id), { initialProps: { id: 'c0' } })
    for (const id of ['c0', 'c1', 'c2', 'c0']) {
      act(() => store.openChat(id))
      act(() => history(id, [answer('m')]))
      tab.rerender({ id })
      await act(async () => {})
    }
    const opened = sent.filter(({ type }) => type === 'chat.open' || type === 'chat.close')
    expect(opened).toEqual(['c0', 'c1', 'c2'].map((chat) => ({ type: 'chat.open', chat })))
    // Of the helpers' own, the newest ten are held.
    expect(talks.filter((id) => !store.chatNow(id).data)).toEqual(talks.slice(0, 2))
    tab.unmount()
  })
})

describe('reading a chat ahead', () => {
  const list = (ids: string[], more: Record<string, object> = {}) =>
    hear({
      type: 'chat.list',
      chats: ids.map((id) => ({ id, title: id, state: 'idle', unread: true, ...more[id] })),
    } as unknown as HostMessage)
  const opens = () => sent.flatMap((m) => (m.type === 'chat.open' ? [m.chat] : []))
  const closes = () => sent.flatMap((m) => (m.type === 'chat.close' ? [m.chat] : []))

  it('goes one at a time, the row rested on last next, and leaves the chat unread', async () => {
    const store = await import('./store')
    act(() => list(['a', 'b', 'c', 'busy'], { busy: { state: 'running' } }))
    store.readAhead('a')
    store.readAhead('b')
    store.readAhead('c')
    expect(sent.filter((m) => m.type === 'chat.open')).toEqual([
      { type: 'chat.open', chat: 'a', ahead: true },
    ])
    act(() => history('a', [answer('m')]))
    expect(opens()).toEqual(['a', 'c'])
    act(() => history('c', [answer('m')]))
    // Held already, or at work: nothing to read.
    store.readAhead('a')
    store.readAhead('busy')
    expect(opens()).toEqual(['a', 'c'])
    expect(sent.some((m) => m.type === 'chat.read')).toBe(false)
    // The click finds it here, tells the engine that it's looked at, and only then it's read.
    const view = renderHook(() => store.useChat('a'))
    act(() => store.setCurrentChat('a'))
    expect(view.result.current.items).toEqual([answer('m')])
    expect(opens()).toEqual(['a', 'c'])
    expect(sent).toContainEqual({ type: 'chat.shown', chat: 'a', shown: true })
    expect(sent).toContainEqual({ type: 'chat.read', chat: 'a', unread: false })
    view.unmount()
  })

  it('lets go of a chat the server went down over, and reads it only once it is opened', async () => {
    const store = await import('./store')
    act(() => list(['a', 'b'], { a: { state: 'waiting' } }))
    store.readAhead('a')
    store.readAhead('b')
    sent.length = 0
    act(() => history('a', [answer('note:load')], { failed: 'The server stopped.' }))
    expect(sent).toEqual([
      { type: 'chat.close', chat: 'a', crashed: true },
      { type: 'chat.open', chat: 'b', ahead: true },
    ])
    act(() => history('b', [answer('m')]))
    sent.length = 0
    store.readAhead('a')
    expect(sent).toEqual([])
    act(() => store.openChat('a'))
    expect(opens()).toEqual(['a'])
  })

  it('lets go of all that was read ahead when the server keeps stopping, and of no other', async () => {
    const store = await import('./store')
    act(() => list(['a', 'b', 'c']))
    for (const id of ['a', 'b']) {
      store.readAhead(id)
      act(() => history(id, [answer('m')]))
    }
    act(() => store.openChat('c'))
    act(() => history('c', [answer('m')]))
    sent.length = 0
    act(() => store.leaveChatsAhead())
    expect(sent).toEqual([
      { type: 'chat.close', chat: 'a', crashed: true },
      { type: 'chat.close', chat: 'b', crashed: true },
    ])
    expect(store.chatNow('c').data?.loaded).toBe(true)
    store.readAhead('a')
    expect(opens()).toEqual([])
  })

  it('keeps the last few nobody opened, and none that could not be read', async () => {
    const store = await import('./store')
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    act(() => list(ids))
    for (const id of ids) {
      store.readAhead(id)
      if (id === 'c') act(() => store.openChat('c'))
      act(() => history(id, [answer('m')], id === 'b' ? { failed: 'The server stopped.' } : {}))
    }
    // b was not read, c was opened: of the others all four are held.
    expect(closes()).toEqual(['b'])
    expect(store.chatNow('b').data).toBeUndefined()
    act(() => list([...ids, 'g']))
    store.readAhead('g')
    act(() => history('g', [answer('m')]))
    expect(closes()).toEqual(['b', 'a'])
    expect(store.chatNow('c').data?.loaded).toBe(true)
  })
})

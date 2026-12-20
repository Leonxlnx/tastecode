// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import type { ChatSummary, HostMessage } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

let hear: (message: HostMessage) => void = () => {}

vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    on: (listener: (message: HostMessage) => void) => {
      hear = listener
      return () => {}
    },
    send: () => {},
  },
  request: vi.fn(),
}))

// The engine builds every chat.list afresh: new objects even for chats that did not change.
const chat = (id: string, more: Record<string, unknown> = {}) =>
  ({
    id,
    title: id,
    unread: false,
    state: 'idle',
    updated: 1,
    waiting: [{ kind: 'approval', id: 'w' }],
    ...more,
  }) as unknown as ChatSummary
const list = (...chats: ChatSummary[]) =>
  act(() => hear({ type: 'chat.list', chats } as HostMessage))

beforeEach(() => {
  vi.resetModules()
})

describe('a chat list that says nothing new', () => {
  it('keeps the list the window holds: no redraw, no sidebar snapshot', async () => {
    const store = await import('./store')
    list(chat('a'), chat('b'))
    const before = vi.fn()
    store.beforeChatsChange(before)
    let renders = 0
    const { result } = renderHook(() => {
      renders++
      return store.useChats()
    })
    const held = result.current
    const drawn = renders
    list(chat('a'), chat('b'))
    expect(result.current).toBe(held)
    expect(renders).toBe(drawn)
    expect(before).not.toHaveBeenCalled()
  })

  it('keeps the chats that did not change when one of them did', async () => {
    const store = await import('./store')
    list(chat('a'), chat('b'))
    const a = store.chatNow('a').summary
    const b = store.chatNow('b').summary
    const before = vi.fn()
    store.beforeChatsChange(before)
    list(chat('a', { state: 'running' }), chat('b'))
    expect(store.chatNow('a').summary).not.toBe(a)
    expect(store.chatNow('a').summary?.state).toBe('running')
    expect(store.chatNow('b').summary).toBe(b)
    expect(before).toHaveBeenCalledTimes(1)
  })

  it('takes a new order, a removed chat and a change deep inside one', async () => {
    const store = await import('./store')
    list(chat('a'), chat('b'), chat('c'))
    const c = store.chatNow('c').summary
    list(chat('c'), chat('a'))
    expect(store.chatNow('b').summary).toBeUndefined()
    expect(store.chatNow('c').summary).toBe(c)
    const { result } = renderHook(() => store.useChats())
    expect(result.current.map((one) => one.id)).toEqual(['c', 'a'])
    list(chat('c'), chat('a', { waiting: [{ kind: 'input', id: 'w' }] }))
    const a = store.chatNow('a').summary as unknown as { waiting: { kind: string }[] }
    expect(a.waiting[0]?.kind).toBe('input')
  })
})

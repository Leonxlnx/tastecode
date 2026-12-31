// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import type { ChatSummary, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

describe('the notification of a finished chat', () => {
  const helpers = { background: { agents: 2, commands: 0, since: 1, busy: true } }
  const running = { state: 'running', waiting: undefined }

  /** The window in the background, and what it was told to show. */
  async function away() {
    vi.useFakeTimers()
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    await import('./store')
    const { HELPERS_SETTLE_MS, SETTLE_MS } = await import('../features/notify/news')
    const said: string[] = []
    ;(window as unknown as { yolren?: unknown }).yolren = {
      notify: ({ body }: { body: string }) => said.push(body),
    }
    return {
      said,
      soon: () => vi.advanceTimersByTime(SETTLE_MS.done),
      settle: () => vi.advanceTimersByTime(HELPERS_SETTLE_MS),
    }
  }
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (window as unknown as { yolren?: unknown }).yolren
  })

  it('waits for the helpers that go on after the turn', async () => {
    const { said, settle } = await away()
    list(chat('a', running))
    list(chat('a', helpers))
    settle()
    expect(said).toEqual([])
    list(chat('a'))
    expect(said).toEqual([])
    settle()
    expect(said).toEqual(['Finished'])
    // Once.
    list(chat('a', { updated: 2 }))
    settle()
    expect(said).toEqual(['Finished'])
  })

  it('leaves the word to the turn the agent begins once its helpers are done', async () => {
    const { said, soon, settle } = await away()
    list(chat('a', running))
    list(chat('a', helpers))
    list(chat('a'))
    list(chat('a', running))
    settle()
    expect(said).toEqual([])
    list(chat('a'))
    soon()
    expect(said).toEqual(['Finished'])
    settle()
    expect(said).toEqual(['Finished'])
  })

  it('is still owed when the turn the agent begins then changes nothing', async () => {
    const { said, soon, settle } = await away()
    const minor = { ended: { said: 'Both reviews are in.', minor: true } }
    list(chat('a', running))
    list(chat('a', helpers))
    // One of two helpers is done: the turn the agent begins for it is no news by itself.
    list(chat('a', { ...running, ...helpers }))
    list(chat('a', { ...helpers, ...minor }))
    settle()
    expect(said).toEqual([])
    list(chat('a', running))
    list(chat('a', minor))
    soon()
    expect(said).toEqual(['Both reviews are in.'])
    // Told once: the next such turn says nothing.
    list(chat('a', running))
    list(chat('a', minor))
    settle()
    expect(said).toEqual(['Both reviews are in.'])
  })

  it('comes at once when only a command goes on, and names it', async () => {
    const { said, soon } = await away()
    list(chat('a', running))
    list(chat('a', { background: { agents: 0, commands: 1, since: 1, busy: true } }))
    soon()
    expect(said).toEqual(['Finished, 1 background task still running'])
  })

  it('says that the helpers stopped when they were lost before they finished', async () => {
    const { said, settle } = await away()
    list(chat('a', running))
    list(chat('a', helpers))
    list(chat('a', { lost: { count: 2, names: ['Read the parser', 'Review the tests'] } }))
    settle()
    expect(said).toEqual(['2 background tasks stopped before they finished'])
  })

  it('says that a helper needs you after the turn', async () => {
    const { said, settle } = await away()
    list(chat('a', running))
    list(chat('a', helpers))
    // A host that doesn't say what for.
    list(chat('a', { ...helpers, state: 'waiting', waiting: undefined }))
    settle()
    expect(said).toEqual(['Needs you'])
  })

  it('says what a helper asks, in a turn of the chat and after it, once each', async () => {
    const { said, soon, settle } = await away()
    const asks = (id: string) => ({ kind: 'approval', id, text: `Beans: ${id}`, helper: id })
    list(chat('a', running))
    list(chat('a', { ...running, waiting: [asks('one')] }))
    list(chat('a', { ...running, waiting: [asks('one')], updated: 2 }))
    soon()
    expect(said).toEqual(['Needs you: Beans: one'])
    list(chat('a', running))
    list(chat('a', helpers))
    list(chat('a', { ...helpers, waiting: [asks('two')] }))
    settle()
    expect(said).toEqual(['Needs you: Beans: one', 'Needs you: Beans: two'])
  })
})

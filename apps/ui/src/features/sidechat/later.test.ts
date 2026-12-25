// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const deleteChat = vi.hoisted(() => vi.fn())
vi.mock('../../host', () => ({
  host: { on: (listener: (message: unknown) => void) => heard.add(listener) },
}))
vi.mock('../../chat/store', () => ({ deleteChat }))

const LEFT = 'yolren.sidechat.deleting.'
const chat = { id: 'side-1', title: 'A question' }
const tell = (message: unknown) => {
  for (const listener of heard) listener(message)
}
const list = (...ids: string[]) => tell({ type: 'chat.list', chats: ids.map((id) => ({ id })) })
/** A chat in the list; `more`: how it stands, and when it last did something. */
const rows = (id: string, more: object = {}) =>
  tell({ type: 'chat.list', chats: [{ id, state: 'idle', updated: 1, ...more }] })
const noted = (id: string) => localStorage.getItem(LEFT + id) !== null
const close = () => window.dispatchEvent(new Event('pagehide'))
/** Another window wrote it: that is how this one hears. */
const stored = (id: string) =>
  window.dispatchEvent(Object.assign(new Event('storage'), { key: LEFT + id }))

/** A window of its own: what it holds in memory is its own, the storage is everyone's. */
async function opened() {
  vi.resetModules()
  return import('./later')
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  heard.clear()
  deleteChat.mockClear()
})
afterEach(() => vi.useRealTimers())

it('deletes after the time for Undo, and forgets it once the chat is gone', async () => {
  const side = await opened()
  side.deleteLater(chat)
  expect(localStorage.getItem(LEFT + chat.id)).not.toBeNull()
  vi.advanceTimersByTime(side.UNDO_MS)
  expect(deleteChat.mock.calls).toEqual([[chat.id]])
  expect(localStorage.getItem(LEFT + chat.id)).not.toBeNull()
  tell({ type: 'chat.deleted', chat: chat.id, gone: true })
  expect(localStorage.getItem(LEFT + chat.id)).toBeNull()
})

it('never deletes after Undo: not later, not on closing, not from the main window', async () => {
  const side = await opened()
  const main = await opened()
  side.deleteLater(chat)
  side.undoDelete()
  vi.advanceTimersByTime(side.UNDO_MS)
  close()
  main.finishDeletions()
  list(chat.id)
  stored(chat.id)
  expect(deleteChat).not.toHaveBeenCalled()
})

it('leaves a chat to the main window when its own closes', async () => {
  // The main window of the test before still listens to the storage: not to this chat.
  const chat = { id: 'side-2', title: 'Another question' }
  const main = await opened()
  main.finishDeletions()
  list(chat.id, 'other')
  const side = await opened()
  side.deleteLater(chat)
  // Undo can still be pressed there.
  stored(chat.id)
  expect(deleteChat).not.toHaveBeenCalled()
  close()
  expect(deleteChat).not.toHaveBeenCalled()
  stored(chat.id)
  stored(chat.id)
  expect(deleteChat.mock.calls).toEqual([[chat.id]])
})

it('finishes at the next start, under the server’s id, and does not try a refused one again', async () => {
  const side = await opened()
  side.deleteLater(chat)
  close()
  localStorage.setItem('tastecode.ui.chatAliases', JSON.stringify([[chat.id, 'thread-1']]))
  heard.clear()
  const main = await opened()
  main.finishDeletions()
  list()
  expect(deleteChat).not.toHaveBeenCalled()
  list('thread-1')
  list('thread-1')
  expect(deleteChat.mock.calls).toEqual([['thread-1']])
  tell({ type: 'chat.deleted', chat: 'thread-1', gone: false })
  expect(localStorage.getItem(LEFT + chat.id)).toBeNull()
})

/** The app goes, with or without a word (`close`), and starts again: its main window. */
async function restarted() {
  const now = Date.now()
  // Which sets the clock back to where it began.
  vi.clearAllTimers()
  vi.setSystemTime(now)
  heard.clear()
  deleteChat.mockClear()
  const main = await opened()
  main.finishDeletions()
  return main
}

it('keeps a chat whose app went without a word before its Undo was up', async () => {
  // Undo may have been pressed, and got lost with the app.
  for (const wait of [0, 61_000]) {
    const side = await opened()
    side.deleteLater(chat)
    vi.setSystemTime(Date.now() + wait)
    await restarted()
    rows(chat.id)
    vi.advanceTimersByTime(3_600_000)
    rows(chat.id)
    await restarted()
    rows(chat.id)
    expect(deleteChat).not.toHaveBeenCalled()
    expect(noted(chat.id)).toBe(false)
  }
})

it('leaves a chat to its own window for as long as that has its Undo, whatever the clock says', async () => {
  const main = await opened()
  main.finishDeletions()
  const side = await opened()
  side.deleteLater(chat)
  stored(chat.id)
  vi.setSystemTime(Date.now() + 3_600_000)
  list(chat.id)
  expect(deleteChat).not.toHaveBeenCalled()
  side.undoDelete()
  expect(noted(chat.id)).toBe(false)
})

it('keeps a chat that was used after its time for Undo, and forgets the deletion', async () => {
  const side = await opened()
  side.deleteLater(chat)
  close()
  await restarted()
  vi.advanceTimersByTime(3_600_000)
  rows(chat.id, { updated: Date.now() })
  expect(deleteChat).not.toHaveBeenCalled()
  expect(noted(chat.id)).toBe(false)
  // At work as the app starts again.
  side.deleteLater(chat)
  close()
  await restarted()
  rows(chat.id, { state: 'running' })
  vi.advanceTimersByTime(3_600_000)
  expect(deleteChat).not.toHaveBeenCalled()
  expect(noted(chat.id)).toBe(false)
})

it('does not take the end of the turn it stopped for use', async () => {
  const side = await opened()
  rows(chat.id, { state: 'running' })
  side.deleteLater(chat)
  vi.advanceTimersByTime(2_000)
  rows(chat.id, { updated: Date.now() })
  close()
  await restarted()
  rows(chat.id, { updated: Date.now() })
  expect(deleteChat.mock.calls).toEqual([[chat.id]])
  // One that takes its time to stop goes as well.
  const slow = await opened()
  deleteChat.mockClear()
  rows('side-slow', { state: 'running' })
  slow.deleteLater({ id: 'side-slow', title: 'At work' })
  rows('side-slow', { state: 'running' })
  vi.advanceTimersByTime(slow.UNDO_MS)
  expect(deleteChat.mock.calls).toEqual([['side-slow']])
})

it('keeps a chat that is at work again before its time for Undo is up', async () => {
  const side = await opened()
  rows(chat.id)
  side.deleteLater(chat)
  vi.advanceTimersByTime(4_000)
  rows(chat.id, { state: 'running', updated: Date.now() })
  rows(chat.id, { updated: Date.now() })
  vi.advanceTimersByTime(side.UNDO_MS)
  expect(deleteChat).not.toHaveBeenCalled()
  expect(noted(chat.id)).toBe(false)
})

it('keeps a chat that was stopped with Delete and is at work again since', async () => {
  const side = await opened()
  rows(chat.id, { state: 'running' })
  side.deleteLater(chat)
  rows(chat.id, { updated: Date.now() })
  vi.advanceTimersByTime(3_000)
  // From the phone: asked and answered before the time for Undo is up.
  rows(chat.id, { state: 'running', updated: Date.now() })
  rows(chat.id, { updated: Date.now() })
  vi.advanceTimersByTime(side.UNDO_MS)
  expect(deleteChat).not.toHaveBeenCalled()
  expect(noted(chat.id)).toBe(false)
})

it('deletes at the next start what was asked for as the app closed, with no answer', async () => {
  const side = await opened()
  side.deleteLater(chat)
  vi.advanceTimersByTime(side.UNDO_MS)
  expect(deleteChat.mock.calls).toEqual([[chat.id]])
  close()
  await restarted()
  rows(chat.id)
  expect(deleteChat.mock.calls).toEqual([[chat.id]])
})

const line = (state: string) => tell({ type: 'engine.state', state })

it('waits with a deletion while the line to the server is down, and with it Undo', async () => {
  const side = await opened()
  rows(chat.id)
  side.deleteLater(chat)
  line('reconnecting')
  vi.advanceTimersByTime(side.UNDO_MS + 5_000)
  rows(chat.id)
  line('open')
  vi.advanceTimersByTime(2_000)
  expect(deleteChat).not.toHaveBeenCalled()
  rows(chat.id)
  vi.advanceTimersByTime(1_000)
  expect(deleteChat.mock.calls).toEqual([[chat.id]])
})

it('looks at a chat before it goes, also when another is deleted while the line is down', async () => {
  const main = await restarted()
  const other = { id: 'side-3', title: 'One more' }
  const both = (used: number) =>
    tell({
      type: 'chat.list',
      chats: [chat.id, other.id].map((id, at) => ({ id, state: 'idle', updated: at ? 1 : used })),
    })
  for (const [use, gone] of [
    [true, []],
    [false, [[chat.id]]],
  ] as const) {
    both(1)
    line('reconnecting')
    main.deleteLater(chat)
    vi.advanceTimersByTime(2_000)
    main.deleteLater(other)
    vi.advanceTimersByTime(20_000)
    expect(deleteChat).not.toHaveBeenCalled()
    line('open')
    both(use ? Date.now() : 1)
    expect(deleteChat.mock.calls).toEqual(gone)
    main.undoDelete()
    tell({ type: 'chat.deleted', chat: chat.id, gone: true })
    expect([noted(chat.id), noted(other.id)]).toEqual([false, false])
  }
})

describe('a deletion that got no answer', () => {
  const lost = () => tell({ type: 'chat.deleted', chat: chat.id, gone: false, lost: true })

  async function unanswered() {
    const main = await restarted()
    rows(chat.id)
    main.deleteLater(chat)
    vi.advanceTimersByTime(main.UNDO_MS)
    expect(deleteChat).toHaveBeenCalledTimes(1)
    line('reconnecting')
    rows(chat.id)
    lost()
    expect(noted(chat.id)).toBe(true)
  }

  it('is asked for again once the chats are listed after it, then only now and again', async () => {
    await unanswered()
    // From before the line went: it says nothing about what happened since.
    rows(chat.id)
    line('open')
    expect(deleteChat).toHaveBeenCalledTimes(1)
    rows(chat.id)
    expect(deleteChat).toHaveBeenCalledTimes(2)
    lost()
    rows(chat.id)
    expect(deleteChat).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(60_000)
    expect(deleteChat).toHaveBeenCalledTimes(3)
    tell({ type: 'chat.deleted', chat: chat.id, gone: false })
    expect(noted(chat.id)).toBe(false)
  })

  it('is given up for a chat that was opened again since', async () => {
    await unanswered()
    localStorage.setItem('tastecode.ui.chatAliases', JSON.stringify([[chat.id, 'thread-1']]))
    const side = await opened()
    side.openedAgain('thread-1')
    line('open')
    rows('thread-1')
    expect(deleteChat).toHaveBeenCalledTimes(1)
    expect(noted(chat.id)).toBe(false)
  })

  it('is given up for a chat that was used since', async () => {
    await unanswered()
    vi.advanceTimersByTime(20_000)
    line('open')
    rows(chat.id, { updated: Date.now() })
    expect(deleteChat).toHaveBeenCalledTimes(1)
    expect(noted(chat.id)).toBe(false)
  })
})

// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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

// @vitest-environment happy-dom
import type { ChatSummary, ClientMessage, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Deleting chats over a window that closes and starts again: every start is its own modules.
const line = vi.hoisted(() => ({
  listeners: new Set<(message: never) => void>(),
  sent: [] as unknown[],
}))
vi.mock('../../host', async (original) => {
  const real = await original<typeof import('../../host')>()
  return {
    ...real,
    host: {
      ...real.host,
      demo: false,
      available: true,
      engine: true,
      on: (listener: (message: never) => void) => {
        line.listeners.add(listener)
        return () => void line.listeners.delete(listener)
      },
      send: (message: unknown) => void line.sent.push(message),
    },
  }
})

const KEY = 'tastecode.chats.deleting'
const NOW = Date.UTC(2026, 11, 31, 6, 0)
const chat = (id: string, more: Partial<ChatSummary> = {}): ChatSummary =>
  ({ id, title: id, cwd: 'E:/web', created: 1, updated: 1, state: 'idle', ...more }) as ChatSummary
const tell = (message: HostMessage) => {
  for (const listener of [...line.listeners]) listener(message as never)
}
const list = (...chats: ChatSummary[]) => tell({ type: 'chat.list', chats } as HostMessage)
const asked = () =>
  (line.sent as ClientMessage[]).flatMap((one) => (one.type === 'chat.delete' ? [one.chat] : []))

/** A window that starts: what the one before it held is gone but for what it wrote down. */
let close = () => {}
async function start() {
  vi.resetModules()
  const listen = vi.spyOn(window, 'addEventListener')
  line.listeners.clear()
  line.sent.length = 0
  const deleting = await import('./deleting')
  deleting.startDeleting()
  // Only this window closes; the ones before it are gone with theirs.
  const hide = listen.mock.calls.find(([type]) => type === 'pagehide')![1] as () => void
  listen.mockRestore()
  window.removeEventListener('pagehide', hide)
  close = hide
  tell({ type: 'engine.state', state: 'open' } as HostMessage)
  return deleting
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  localStorage.clear()
})
afterEach(() => void vi.useRealTimers())

it('a window that closes while Undo is up deletes them at its next start', async () => {
  const { deleteChats } = await start()
  list(chat('a'), chat('b'), chat('c'))
  deleteChats(['a', 'b'])
  close()
  // Asked for as it closes, the server might hear of one and not of the other.
  expect(asked()).toEqual([])

  await start()
  expect(asked()).toEqual([])
  list(chat('a'), chat('b'), chat('c'))
  expect(asked()).toEqual(['a', 'b'])
  tell({ type: 'chat.deleted', chat: 'a', gone: true } as HostMessage)
  tell({ type: 'chat.deleted', chat: 'b', gone: true } as HostMessage)
  expect(localStorage.getItem(KEY)).toBeNull()
})

it('goes on with those the server was not asked for before the window closed', async () => {
  const { deleteChats, DELETE_UNDO_MS, AT_ONCE } = await start()
  const all = Array.from({ length: AT_ONCE + 2 }, (_, i) => `x${i}`)
  list(...all.map((id) => chat(id)))
  deleteChats(all)
  // The sidebar's line, which shows the notice, says when it has gone.
  const { doneNotice } = await import('./store')
  vi.advanceTimersByTime(DELETE_UNDO_MS)
  doneNotice(1)
  expect(asked()).toEqual(all.slice(0, AT_ONCE))
  tell({ type: 'chat.deleted', chat: 'x0', gone: true } as HostMessage)
  close()

  await start()
  // x1 went while no window heard of it: nothing is left to ask for.
  list(...all.slice(2).map((id) => chat(id)))
  expect(asked()).toEqual(all.slice(2, 2 + AT_ONCE))
})

it('keeps them when the app went without a word while Undo was up', async () => {
  const { deleteChats } = await start()
  list(chat('a'), chat('b'))
  deleteChats(['a'])
  expect(localStorage.getItem(KEY)).toContain('"a"')

  await start()
  list(chat('a'), chat('b'))
  vi.advanceTimersByTime(60_000)
  expect(asked()).toEqual([])
  expect(localStorage.getItem(KEY)).toBeNull()
})

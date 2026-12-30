// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const M = 60_000
const NOW = new Date(2026, 11, 30, 14, 20).getTime()
const chat = (id: string, ago: number, more: Partial<ChatSummary> = {}) =>
  ({
    id,
    title: id,
    cwd: 'D:\\app',
    created: NOW - ago,
    updated: NOW - ago,
    state: 'idle',
    unread: false,
    ...more,
  }) as unknown as ChatSummary

// The window's chats, as chat/store has them: those who hear of a change before it come first.
const store = vi.hoisted(() => ({
  chats: [] as ChatSummary[],
  before: new Set<() => void>(),
  after: new Set<() => void>(),
}))
vi.mock('./chat/store', async (original) => {
  const real = await original<typeof import('./chat/store')>()
  return {
    ...real,
    useChats: () =>
      useSyncExternalStore(
        (hear) => {
          store.after.add(hear)
          return () => store.after.delete(hear)
        },
        () => store.chats,
      ),
    useChatsKnown: () => true,
    beforeChatsChange: (hear: () => void) => {
      store.before.add(hear)
      return () => store.before.delete(hear)
    },
  }
})
const change = (chats: ChatSummary[]) =>
  act(() => {
    for (const hear of store.before) hear()
    store.chats = chats
    for (const hear of store.after) hear()
  })

const { ChatList } = await import('./ChatList')
const { STILL_MS } = await import('./features/sidebar/still')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

const FIRST = [chat('one', M), chat('two', 5 * M), chat('works', 60 * M, { state: 'running' })]
const ENDED = [
  chat('works', 0, { unread: true }),
  chat('one', M),
  chat('two', 0, { state: 'running' }),
]

let root: Root
beforeEach(async () => {
  vi.useFakeTimers({ now: NOW })
  localStorage.clear()
  store.chats = FIRST
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root.render(
      <ChatList selected={null} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const rows = () =>
  [...document.querySelectorAll('.yl-crow')].map((row) => [
    row.querySelector('.yl-crow__text')!.textContent,
    row.querySelector('.yl-crow__meta')!.textContent,
  ])
const point = (type: 'pointermove' | 'pointerout') =>
  act(() => {
    document
      .querySelector('.yl-chats')!
      .dispatchEvent(new PointerEvent(type, { bubbles: true, relatedTarget: document.body }))
  })

it('puts what works now first, and moves the rows as chats begin and end', () => {
  expect(rows()).toEqual([
    ['works', 'now'],
    ['one', '1m'],
    ['two', '5m'],
  ])
  change(ENDED)
  expect(rows()).toEqual([
    ['two', 'now'],
    ['works', 'now'],
    ['one', '1m'],
  ])
})

it('leaves the rows where they are while the pointer is at them', () => {
  point('pointermove')
  change(ENDED)
  expect(rows().map(([title]) => title)).toEqual(['works', 'one', 'two'])
  act(() => void vi.advanceTimersByTime(STILL_MS + 10))
  expect(rows().map(([title]) => title)).toEqual(['two', 'works', 'one'])
})

it('moves them at once when it leaves', () => {
  point('pointermove')
  change(ENDED)
  point('pointerout')
  expect(rows().map(([title]) => title)).toEqual(['two', 'works', 'one'])
})

// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The projects can be listed a moment before their chats: when those came, the rows glided from
// the heap they stood in and crossed each other. The first list fades in where it stands.
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const store = vi.hoisted(() => ({
  chats: [] as unknown[],
  known: false,
  before: new Set<() => void>(),
  heard: new Set<() => void>(),
}))
vi.mock('./chat/store', async (original) => {
  const real = await original<typeof import('./chat/store')>()
  const { useSyncExternalStore } = await import('react')
  const hear = (one: () => void) => {
    store.heard.add(one)
    return () => store.heard.delete(one)
  }
  return {
    ...real,
    useChats: () => useSyncExternalStore(hear, () => store.chats as ChatSummary[]),
    useChatsKnown: () => useSyncExternalStore(hear, () => store.known),
    beforeChatsChange: (one: () => void) => {
      store.before.add(one)
      return () => store.before.delete(one)
    },
  }
})

const { ChatList } = await import('./ChatList')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.UTC(2026, 11, 18, 6, 0)
const chat = (n: number) => ({
  id: `c${n}`,
  title: `Chat ${n}`,
  cwd: 'D:\\p',
  created: NOW - n * 60_000,
  updated: NOW - n * 60_000,
  state: 'idle',
})

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
const had = {
  animate: proto['animate'],
  getAnimations: proto['getAnimations'],
  getClientRects: proto['getClientRects'],
  getBoundingClientRect: proto['getBoundingClientRect'],
}
let moved: { row: string; frames: Record<string, unknown>[] }[] = []
let root: Root
let host: HTMLElement

beforeEach(() => {
  moved = []
  Object.assign(store, { chats: [], known: false })
  localStorage.clear()
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize: 'list', sort: 'updated', collapsed: [], more: [] }),
  )
  proto['getAnimations'] = () => []
  proto['getClientRects'] = () => [new DOMRect(0, 0, 1, 1)]
  // Every row stands 30 px under the one before it.
  proto['getBoundingClientRect'] = function (this: HTMLElement) {
    const at = [...document.querySelectorAll('[data-flip]')].indexOf(this)
    return new DOMRect(0, Math.max(at, 0) * 30, 240, 30)
  }
  proto['animate'] = function (this: HTMLElement, frames: Record<string, unknown>[]) {
    moved.push({ row: this.dataset['flip'] ?? 'copy', frames })
    return { finished: new Promise(() => {}), cancel: () => {}, addEventListener: () => {} }
  }
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  Object.assign(proto, had)
})

async function come(chats: unknown[]) {
  moved = []
  await act(async () => {
    for (const one of store.before) one()
    Object.assign(store, { chats, known: true })
    for (const one of store.heard) one()
  })
}

const glided = () => moved.filter(({ frames }) => !('opacity' in frames[0]!)).map(({ row }) => row)

it('fades the first list in where it stands, and glides from then on', async () => {
  await act(async () =>
    root.render(
      <ChatList selected={null} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
  await come([chat(1), chat(2)])
  expect(moved.map(({ row }) => row)).toEqual(expect.arrayContaining(['chat:c1', 'chat:c2']))
  expect(glided()).toEqual([])
  // The heading was there and stays there.
  expect(moved.map(({ row }) => row)).not.toContain('head:chats')

  await come([chat(0), chat(1), chat(2)])
  expect(glided()).toEqual(['chat:c1', 'chat:c2'])
})

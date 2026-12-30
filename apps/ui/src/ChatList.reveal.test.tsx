// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A chat opened from Search, a tab or a notification could be hundreds of rows down the list: it
// stood on, and nothing in it said which chat was up.
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const NOW = Date.UTC(2026, 11, 18, 6, 0)
const CHATS: ChatSummary[] = Array.from(
  { length: 300 },
  (_, i) =>
    ({
      id: `c${i}`,
      title: `Chat ${i}`,
      cwd: `/p${Math.floor(i / 10)}`,
      created: NOW - i * 60_000,
      updated: NOW - i * 60_000,
      state: 'idle',
    }) as unknown as ChatSummary,
)
const list = vi.hoisted(() => ({ chats: [] as unknown[], known: true }))
vi.mock('./chat/store', async (original) => ({
  ...(await original<typeof import('./chat/store')>()),
  useChats: () => list.chats,
  useChatsKnown: () => list.known,
}))

const { ChatList } = await import('./ChatList')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  addEventListener: () => {},
})

// happy-dom lays nothing out: every row and project is 30 px high, in its order, under a list of
// 600 px whose scroll moves them.
const VIEW = 600
const real = {
  rect: HTMLElement.prototype.getBoundingClientRect,
  rects: HTMLElement.prototype.getClientRects,
  scrollBy: HTMLElement.prototype.scrollBy,
}
const glided = vi.fn()
let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  list.chats = CHATS
  list.known = true
  glided.mockClear()
  HTMLElement.prototype.getClientRects = function () {
    return [new DOMRect()] as unknown as DOMRectList
  }
  HTMLElement.prototype.scrollBy = glided as typeof real.scrollBy
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains('yl-chats')) return new DOMRect(0, 0, 240, VIEW)
    const flip = this.dataset['flip']
    if (!flip) return real.rect.call(this)
    const area = this.closest('.yl-chats')!
    const at = [...area.querySelectorAll('[data-flip]')].indexOf(this)
    return new DOMRect(0, at * 30 - area.scrollTop, 240, 28)
  }
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  HTMLElement.prototype.getBoundingClientRect = real.rect
  HTMLElement.prototype.getClientRects = real.rects
  HTMLElement.prototype.scrollBy = real.scrollBy
})

const show = (selected: string | null) =>
  act(async () =>
    root.render(
      <ChatList selected={selected} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
const area = () => host.querySelector<HTMLElement>('.yl-chats')!
const topOf = (flip: string) =>
  area().querySelector<HTMLElement>(`[data-flip="${flip}"]`)!.getBoundingClientRect().top
/** Where a row ends up: what the list jumped, and what it glides after that. */
const landsAt = (flip: string) =>
  topOf(flip) - glided.mock.calls.reduce((sum, [to]) => sum + (to as ScrollToOptions).top!, 0)

it('brings a chat opened elsewhere into sight, gliding over the last of the way', async () => {
  await show(null)
  await show('c1')
  expect(area().scrollTop).toBe(0)
  await show('c258')
  expect(landsAt('chat:c258')).toBeCloseTo(VIEW / 2 - 14)
  expect(glided).toHaveBeenCalledOnce()
  expect((glided.mock.calls[0]![0] as ScrollToOptions).top).toBe(VIEW)
})

it('starts at the chat the window came up with, at once', async () => {
  list.known = false
  list.chats = []
  await show('c258')
  list.known = true
  list.chats = CHATS
  await show('c258')
  expect(topOf('chat:c258')).toBeCloseTo(VIEW / 2 - 14)
  expect(glided).not.toHaveBeenCalled()
})

it('waits for a chat that was just sent, and shows a folded project’s row for its chat', async () => {
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize: 'project', sort: 'updated', collapsed: ['project:/p25'], more: [] }),
  )
  list.chats = CHATS.filter(({ id }) => id !== 'c258')
  await show(null)
  await show('c258')
  expect(glided).not.toHaveBeenCalled()
  list.chats = [...CHATS]
  await show('c258')
  expect(landsAt('project:/p25')).toBeCloseTo(VIEW / 2 - 14)
})

it('goes to an archived chat once Archived has opened for it', async () => {
  let opened = () => {}
  const finished = new Promise<void>((done) => (opened = done))
  const was = proto['getAnimations']
  proto['getAnimations'] = function (this: HTMLElement) {
    return this.matches('.yl-acc[data-open]') ? [{ finished }] : []
  }
  try {
    list.chats = CHATS.map((one) => (one.id === 'c258' ? { ...one, archived: true } : one))
    await show(null)
    await show('c258')
    // It was measured while Archived was as good as closed: the list stopped short of the chat.
    expect(area().scrollTop).toBe(0)
    expect(glided).not.toHaveBeenCalled()
    await act(async () => opened())
    expect(landsAt('chat:c258')).toBeCloseTo(VIEW / 2 - 14)
  } finally {
    proto['getAnimations'] = was
  }
})

it('shows a folded group’s row for the chat in it, too', async () => {
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({
      organize: 'activity',
      sort: 'updated',
      collapsed: ['activity:earlier'],
      more: [],
    }),
  )
  list.chats = CHATS.map((one, i) => (i < 60 ? { ...one, pinned: true } : one))
  await show(null)
  await show('c258')
  expect(landsAt('activity:earlier')).toBeCloseTo(VIEW / 2 - 14)
})

it('stays where it is while the chat is in sight, and when the list changes under it', async () => {
  await show(null)
  await show('c258')
  const at = area().scrollTop
  glided.mockClear()
  area().scrollTop = 0
  list.chats = [...CHATS]
  await show('c258')
  expect(area().scrollTop).toBe(0)
  area().scrollTop = at
  expect(glided).not.toHaveBeenCalled()
})

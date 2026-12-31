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
const { openFolders } = await import('./workspace')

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
}
/** How far Archived still pushes its rows down as it opens. */
let opening = 0
let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  list.chats = CHATS
  list.known = true
  opening = 0
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  HTMLElement.prototype.getClientRects = function () {
    return [new DOMRect()] as unknown as DOMRectList
  }
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains('yl-chats')) return new DOMRect(0, 0, 240, VIEW)
    const flip = this.dataset['flip']
    if (!flip) return real.rect.call(this)
    const area = this.closest('.yl-chats')!
    const at = [...area.querySelectorAll('[data-flip]')].indexOf(this)
    const late = this.closest('[aria-label="Archived"]') ? opening : 0
    return new DOMRect(0, at * 30 + late - area.scrollTop, 240, 28)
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
  vi.useRealTimers()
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
const MIDDLE = VIEW / 2 - 14
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))

it('brings a chat opened elsewhere into sight, gliding over the last of the way', async () => {
  await show(null)
  await show('c1')
  expect(area().scrollTop).toBe(0)
  await show('c258')
  // What is further away than the list is high, it has jumped already.
  expect(topOf('chat:c258')).toBeCloseTo(MIDDLE + VIEW)
  await pass(100)
  expect(topOf('chat:c258')).toBeGreaterThan(MIDDLE)
  expect(topOf('chat:c258')).toBeLessThan(MIDDLE + VIEW)
  await pass(400)
  expect(topOf('chat:c258')).toBeCloseTo(MIDDLE)
})

it('is there at once while the sidebar is closed: nobody sees it glide', async () => {
  await show(null)
  host.setAttribute('inert', '')
  await show('c258')
  expect(topOf('chat:c258')).toBeCloseTo(MIDDLE)
})

it('leaves the list to who scrolls it meanwhile, and to the chat opened after', async () => {
  await show(null)
  await show('c258')
  await pass(50)
  area().dispatchEvent(new Event('wheel'))
  const at = area().scrollTop
  await pass(400)
  expect(area().scrollTop).toBe(at)
  await show('c100')
  await pass(50)
  await show('c200')
  await pass(400)
  expect(topOf('chat:c200')).toBeCloseTo(MIDDLE)
})

it('starts at the chat the window came up with, at once', async () => {
  list.known = false
  list.chats = []
  await show('c258')
  list.known = true
  list.chats = CHATS
  await show('c258')
  expect(topOf('chat:c258')).toBeCloseTo(MIDDLE)
})

it('waits for a chat that was just sent, and shows a folded project’s row for its chat', async () => {
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize: 'project', sort: 'updated', collapsed: ['project:/p25'], more: [] }),
  )
  list.chats = CHATS.filter(({ id }) => id !== 'c258')
  await show(null)
  await show('c258')
  await pass(400)
  expect(area().scrollTop).toBe(0)
  list.chats = [...CHATS]
  await show('c258')
  await pass(400)
  expect(topOf('project:/p25')).toBeCloseTo(MIDDLE)
})

it('goes to an archived chat while Archived opens for it', async () => {
  list.chats = CHATS.map((one) => (one.id === 'c258' ? { ...one, archived: true } : one))
  await show(null)
  await show('c258')
  // Measured only once, the list stopped short of it: Archived had not opened yet.
  opening = 900
  await pass(400)
  expect(topOf('chat:c258')).toBeCloseTo(MIDDLE)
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
  await pass(400)
  expect(topOf('activity:earlier')).toBeCloseTo(MIDDLE)
})

it('stays where it is while the chat is in sight, and when the list changes under it', async () => {
  await show(null)
  await show('c258')
  await pass(400)
  area().scrollTop = 0
  list.chats = [...CHATS]
  await show('c258')
  await pass(400)
  expect(area().scrollTop).toBe(0)
})

it('brings the project of a folder dropped or opened again into sight', async () => {
  await show('c1')
  expect(area().scrollTop).toBe(0)
  await act(async () => void (await openFolders(['/p20'])))
  await pass(500)
  expect(topOf('project:/p20')).toBeCloseTo(MIDDLE)
  // The person goes elsewhere; the same folder once more is found again.
  area().scrollTop = 0
  await act(async () => void (await openFolders(['/p20'])))
  await pass(500)
  expect(topOf('project:/p20')).toBeCloseTo(MIDDLE)
})

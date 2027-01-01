// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clockWords } from './when'

vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const list = vi.hoisted(() => ({ chats: [] as unknown[] }))
vi.mock('./chat/store', async (original) => ({
  ...(await original<typeof import('./chat/store')>()),
  useChats: () => list.chats,
  useChatsKnown: () => true,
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

let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

let made = 0
const chat = (cwd: string, more: Partial<ChatSummary> = {}) =>
  ({
    id: `c${++made}`,
    title: 'Fix the login',
    cwd,
    created: made,
    updated: made,
    state: 'idle',
    unread: false,
    ...more,
  }) as unknown as ChatSummary

const show = async (
  chats: ChatSummary[],
  view: { organize?: string; collapsed?: string[] } = {},
) => {
  list.chats = chats
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize: 'project', sort: 'updated', collapsed: [], more: [], ...view }),
  )
  await act(async () =>
    root.render(
      <ChatList selected={null} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
}
const project = (path: string) =>
  host.querySelector<HTMLElement>(`.yl-chats__group--project[data-project="${path}"]`)!

it('says of a folded project what its chats are at: waiting, failed, working or new', async () => {
  const collapsed = ['/wait', '/fail', '/seen', '/work'].map((path) => `project:${path}`)
  await show(
    [
      chat('/wait', { state: 'waiting' }),
      chat('/wait', { state: 'failed', unread: true }),
      chat('/fail', { state: 'failed', unread: true }),
      chat('/fail', { state: 'running' }),
      chat('/seen', { state: 'failed' }),
      chat('/work', { state: 'failed' }),
      chat('/work', { state: 'running' }),
    ],
    { collapsed },
  )
  const said = (path: string) => project(path).querySelector('.yl-cproj__mark')?.textContent
  expect(said('/wait')).toBe('Needs you')
  // A failure is no question that waits for you: the row said "Needs you", with nothing in it that did.
  expect(said('/fail')).toBe('Failed')
  // One you have seen calls no more, and hides nothing that works.
  expect(said('/seen')).toBeUndefined()
  expect(said('/work')).toBe('Running')
})

it('says where a project’s chats are when none of them is listed in it', async () => {
  const later = Date.now() + 3_600_000
  await show([
    chat('/archived', { archived: true }),
    chat('/archived', { archived: true }),
    chat('/snoozed', { snoozed: later }),
    chat('/mixed', { snoozed: later }),
    chat('/mixed', { archived: true }),
  ])
  const words = (path: string) => project(path).querySelector('.yl-chats__empty')?.textContent
  expect(words('/archived')).toBe('Its chats are archived')
  expect(words('/snoozed')).toBe('Its chat is snoozed')
  expect(words('/mixed')).toBe('No other chats')
})

it('hints the whole of a name that is cut off, its day and hour, and where its project is', async () => {
  const hint = (at: HTMLElement, cut: boolean) => {
    at.style.overflowX = 'hidden'
    Object.defineProperty(at, 'scrollWidth', { configurable: true, value: cut ? 300 : 100 })
    Object.defineProperty(at, 'clientWidth', { configurable: true, value: 100 })
    act(() => {
      at.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    })
    return at.getAttribute('title')
  }
  const title = () => host.querySelector<HTMLElement>('.yl-crow__title')!
  const now = Date.now()
  const late = { updated: now - 24 * 3_600_000 }
  const day = `Yesterday at ${clockWords(late.updated)}`
  await show([chat('/work/website', late)])
  const name = host.querySelector<HTMLElement>('.yl-cproj__name')!
  expect(hint(name, true)).toBe('website')
  expect(hint(name, false)).toBeNull()
  expect(hint(title(), true)).toBe(`Fix the login\n${day}`)
  expect(hint(title(), false)).toBe(day)
  expect(host.querySelector('.yl-crow__meta')?.textContent).toBe('1d')

  await act(async () => root.unmount())
  root = createRoot(host)
  await show([chat('/work/website', late)], { organize: 'list' })
  expect(hint(title(), true)).toBe(`Fix the login\n${day}`)
  expect(hint(title(), false)).toBe(day)
  expect(host.querySelector('.f-where')!.textContent).toBe('website')
  expect(host.querySelector('.f-where')!.getAttribute('title')).toBe('/work/website')
})

// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const list = vi.hoisted(() => ({ chats: [] as unknown[], places: [] as unknown[] }))
vi.mock('./chat/store', async (original) => ({
  ...(await original<typeof import('./chat/store')>()),
  useChats: () => list.chats,
  useChatsKnown: () => true,
}))
vi.mock('./features/sidebar/store', async (original) => ({
  ...(await original<typeof import('./features/sidebar/store')>()),
  usePlaces: () => list.places,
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
  Object.assign(list, { chats: [], places: [] })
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

const show = (organize: string, collapsed: string[] = []) => {
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize, sort: 'updated', collapsed, more: [] }),
  )
  return act(async () =>
    root.render(
      <ChatList selected={null} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
}
const said = () => host.textContent!.split('No chats yet').length - 1

it('says once that there are no chats, with an empty project and without one', async () => {
  await show('project')
  expect(said()).toBe(1)
  await act(async () => root.unmount())
  root = createRoot(host)
  list.places = [{ path: 'E:\\garden', name: 'garden', pinned: false }]
  await show('project')
  expect(host.textContent).toContain('garden')
  expect(said()).toBe(1)
})

it('writes a count in the thousands as every other one', async () => {
  list.chats = Array.from({ length: 1648 }, (_, n) => ({
    id: `c${n}`,
    title: `Chat ${n}`,
    cwd: 'E:\\garden',
    created: 1,
    updated: 1,
    state: 'idle',
  }))
  await show('activity', ['activity:earlier'])
  expect(host.querySelector('.yl-cgroup__count')!.textContent).toContain('1,648')
})

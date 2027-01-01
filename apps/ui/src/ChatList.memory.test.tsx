// @vitest-environment happy-dom
import type { HostMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A project's menu, by right-click and by its three dots, leads to what is remembered for it.
const line = vi.hoisted(() => ({
  listeners: new Set<(message: never) => void>(),
  showOf: vi.fn(),
}))
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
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
      send: () => {},
    },
  }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))
vi.mock('./features/memories/memories', async (original) => ({
  ...(await original<typeof import('./features/memories/memories')>()),
  showMemoryOf: line.showOf,
}))

const { ChatList } = await import('./ChatList')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['showPopover'] ??= () => {}
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

let root: Root
let host: HTMLElement
beforeEach(async () => {
  localStorage.clear()
  line.showOf.mockReset()
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
  const tell = (message: HostMessage) => {
    for (const listener of line.listeners) listener(message as never)
  }
  await act(async () => {
    tell({ type: 'engine.state', state: 'open' } as HostMessage)
    tell({
      type: 'places.list',
      places: [
        { path: 'E:/web', name: 'web', pinned: false, created: 2 },
        { path: 'E:/api', name: 'api', pinned: false, created: 1 },
      ],
    } as HostMessage)
    tell({ type: 'chat.list', chats: [] } as unknown as HostMessage)
    root.render(
      <ChatList selected={null} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    )
  })
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const dots = (name: string) =>
  host.querySelector<HTMLButtonElement>(`[aria-label="Options for ${name}"]`)!
const memory = () =>
  [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (one) => one.textContent?.trim() === 'Memory',
  )
const fire = (el: Element, type: string) =>
  act(
    async () =>
      void el.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, clientX: 40 }),
      ),
  )

it('opens a project’s menu by its three dots, and closes it there again', async () => {
  expect(memory()).toBeUndefined()
  await fire(dots('api'), 'click')
  expect(dots('api').getAttribute('aria-expanded')).toBe('true')
  expect(dots('web').getAttribute('aria-expanded')).toBe('false')
  await fire(memory()!, 'click')
  expect(line.showOf).toHaveBeenCalledExactlyOnceWith('E:/api')

  await fire(dots('web'), 'click')
  expect(dots('web').getAttribute('aria-expanded')).toBe('true')
  await fire(dots('web'), 'click')
  expect(dots('web').getAttribute('aria-expanded')).toBe('false')
})

it('has the same in the menu of a right-click', async () => {
  const web = dots('web').parentElement!.querySelector('.yl-cproj')!
  await fire(web, 'contextmenu')
  await fire(memory()!, 'click')
  expect(line.showOf).toHaveBeenCalledExactlyOnceWith('E:/web')
})

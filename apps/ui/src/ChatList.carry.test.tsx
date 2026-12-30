// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The chat menu's "Continue in project…".
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))
const CHAT = {
  id: 'c1',
  title: 'A chat',
  cwd: 'D:\\work',
  created: 1,
  updated: 2,
  state: 'idle',
} as unknown as ChatSummary
vi.mock('./chat/store', async (original) => ({
  ...(await original<typeof import('./chat/store')>()),
  useChats: () => [CHAT],
  useChatsKnown: () => true,
}))
const folder = (path: string) => ({ id: path, path, name: path.slice(3), main: '', branches: [] })
const there = vi.hoisted(() => ({ paths: [] as string[] }))
vi.mock('./features/sidebar/store', async (original) => ({
  ...(await original<typeof import('./features/sidebar/store')>()),
  usePlaces: () => there.paths.map((path) => ({ path, name: path.slice(3), pinned: false })),
}))
vi.mock('./workspace', async (original) => ({
  ...(await original<typeof import('./workspace')>()),
  allProjects: () => there.paths.map(folder),
}))

const { ChatList } = await import('./ChatList')
const { carriedChat, startFresh } = await import('./features/carry/carry')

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

let root: Root
let host: HTMLElement
const opened: string[] = []
beforeEach(() => {
  opened.length = 0
  startFresh()
  localStorage.clear()
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize: 'list', sort: 'updated', collapsed: [], more: [] }),
  )
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const items = () => [
  ...document.querySelectorAll<HTMLElement>('.nd-menu [role="button"], .nd-menu [role="option"]'),
]
const item = (text: string) => items().find((one) => one.textContent?.includes(text))

async function openMenu() {
  await act(async () =>
    root.render(
      <ChatList
        selected={null}
        onSelect={() => {}}
        onNewChat={(project) => opened.push(project)}
        onGone={() => {}}
      />,
    ),
  )
  await act(async () => {
    host
      .querySelector<HTMLElement>('.yl-crow button')!
      .dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }),
      )
  })
}

describe('continuing a chat in another project', () => {
  it('opens a new chat there that carries this one on', async () => {
    there.paths = ['D:\\work', 'D:\\shop']
    await openMenu()
    await act(async () => item('Continue in project')!.click())
    const picker = document.querySelector('[role="dialog"][aria-label="Continue in project"]')!
    const offered = [...picker.querySelectorAll<HTMLElement>('[role="option"]')]
    // Its own project is not another one.
    expect(offered.map((one) => one.textContent)).toEqual([expect.stringContaining('shop')])
    await act(async () => offered[0]!.click())
    expect(opened).toEqual(['D:\\shop'])
    expect(carriedChat()).toBe('c1')
  })

  it('is not offered with no other project', async () => {
    there.paths = ['D:\\work']
    await openMenu()
    expect(item('Rename')).toBeTruthy()
    expect(item('Continue in project')).toBeUndefined()
  })

  it('has no dots after a row that asks in place', async () => {
    there.paths = ['D:\\work', 'D:\\shop']
    await openMenu()
    expect(item('Delete chat')!.textContent).toBe('Delete chat')
    // Another list comes up for this one.
    expect(item('Continue in project')!.textContent).toBe('Continue in project…')
  })
})

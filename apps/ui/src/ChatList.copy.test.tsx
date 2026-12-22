// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The chat menu's "Copy as Markdown" when the clipboard refuses the write.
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
const shown: { chat?: ChatSummary } = {}
const DATA = { items: [], info: null, loaded: true }
vi.mock('./chat/store', async (original) => {
  const real = await original<typeof import('./chat/store')>()
  return {
    ...real,
    useChats: () => [shown.chat ?? CHAT],
    useChatsKnown: () => true,
    useChat: () => DATA,
    // The menu offers Copy as Markdown once the chat's history is loaded.
    useChatReady: () => true,
    wholeChat: async () => DATA,
  }
})
const clip = vi.hoisted(() => ({ copyText: vi.fn(async (_text: string) => {}) }))
vi.mock('./clipboard', () => clip)

const { ChatList } = await import('./ChatList')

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
const unhandled: unknown[] = []
const onUnhandled = (reason: unknown) => unhandled.push(reason)
beforeEach(() => {
  unhandled.length = 0
  process.on('unhandledRejection', onUnhandled)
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
  process.off('unhandledRejection', onUnhandled)
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  delete shown.chat
})

/** Opens the list with its one chat and that chat's menu; what the menu offers. */
async function openMenu(): Promise<HTMLElement[]> {
  await act(async () =>
    root.render(
      <ChatList selected={null} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
  const row = host.querySelector<HTMLElement>('.yl-crow button')!
  await act(async () => {
    row.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    )
  })
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')]
}

describe('Copy as Markdown', () => {
  it('leaves no unhandled rejection when the clipboard refuses', async () => {
    clip.copyText.mockRejectedValueOnce(new Error('Write permission denied'))
    const item = (await openMenu()).find((one) => one.textContent?.trim() === 'Copy as Markdown')!
    expect(item).toBeTruthy()
    await act(async () => item.click())
    await act(async () => new Promise((done) => setTimeout(done, 20)))
    expect(clip.copyText).toHaveBeenCalledTimes(1)
    expect(clip.copyText.mock.calls[0]![0]).toContain('A chat')
    expect(unhandled).toEqual([])
  })
})

describe('the menu of a chat at rest', () => {
  it('still archives and marks it while a command goes on after the turn', async () => {
    shown.chat = {
      ...CHAT,
      unread: false,
      archived: false,
      background: { agents: 0, commands: 1, since: 1, newestCommandAt: 1, busy: true },
    }
    const offered = (await openMenu()).map((one) => one.textContent?.trim())
    expect(offered).toContain('Archive')
    expect(offered).toContain('Mark as unread')
  })
})

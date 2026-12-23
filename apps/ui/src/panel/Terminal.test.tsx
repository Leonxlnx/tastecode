// @vitest-environment happy-dom
import type { ChatSummary, HostMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => ({ listeners: new Set<(message: HostMessage) => void>() }))
vi.mock('../host', async (original) => {
  const real = await original<typeof import('../host')>()
  return {
    ...real,
    host: {
      ...real.host,
      available: true,
      send: () => {},
      on: (listener: (message: HostMessage) => void) => {
        heard.listeners.add(listener)
        return () => heard.listeners.delete(listener)
      },
    },
  }
})
// Its bubble uses the popover API, which the test page has not.
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../Terminal', () => ({
  Terminal: ({ cwd }: { cwd?: string }) => <p className="stub-shell">{cwd ?? '~'}</p>,
}))

const { setCurrentChat } = await import('../chat/store')
const { TerminalPane } = await import('./Terminal')

const chat = (id: string, over: Partial<ChatSummary>): ChatSummary => ({
  id,
  title: id,
  cwd: 'E:/shop',
  agent: 'codex',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
  pinned: false,
  archived: false,
  ...over,
})
const list = (chats: ChatSummary[]) =>
  act(async () => {
    for (const listener of heard.listeners) listener({ type: 'chat.list', chats })
  })

let root: Root
let box: HTMLElement
const shells = () => [...box.querySelectorAll('.stub-shell')].map((one) => one.textContent)
const render = (of: string | null) =>
  act(async () => root.render(<TerminalPane key={of} active chat={of} />))

beforeEach(() => {
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

it('opens the shell in the folder of the chat beside it, once that is known', async () => {
  // After a restart the pane is up before the chats are listed.
  await render('c1')
  expect(shells()).toEqual([])
  expect(box.querySelector<HTMLButtonElement>('[aria-label="New terminal"]')?.disabled).toBe(true)

  await list([chat('c1', { checkout: 'E:/copies/c1' }), chat('c2', { cwd: 'E:/other' })])
  expect(shells()).toEqual(['E:/copies/c1'])

  // Another tab's pane is up before the window has turned to that tab's chat.
  await act(async () => setCurrentChat('c1'))
  await render('c2')
  expect(shells()).toEqual(['E:/other'])
})

it('opens at once in a tab without a chat', async () => {
  await render(null)
  expect(shells()).toHaveLength(1)
})

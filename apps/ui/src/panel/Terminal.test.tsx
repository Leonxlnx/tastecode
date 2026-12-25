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
  Terminal: ({
    id,
    cwd,
    active,
    takesFocus,
  }: {
    id?: string
    cwd?: string
    active: boolean
    takesFocus?: boolean
  }) => (
    <p
      className="stub-shell"
      data-id={id}
      data-active={String(active)}
      data-focus={String(takesFocus ?? true)}
    >
      {cwd ?? '~'}
    </p>
  ),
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
const shellNodes = () => [...box.querySelectorAll<HTMLElement>('.stub-shell')]
const shells = () => shellNodes().map((one) => one.textContent)
const activeShell = () => shellNodes().find((one) => one.dataset['active'] === 'true')
const render = (of: string | null) =>
  act(async () => root.render(<TerminalPane key={of} active chat={of} />))
const renderSamePane = (of: string | null, chosen = true) =>
  act(async () => root.render(<TerminalPane active chat={of} chosen={chosen} />))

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

it('switches to a shell in the new chat folder while keeping the earlier chat shell running', async () => {
  await list([
    chat('c1', { cwd: '/tmp/c1' }),
    chat('c2', { cwd: '/tmp/c2' }),
    chat('c3', { cwd: '/tmp/c1', checkout: '/tmp/copies/c3' }),
  ])
  // Same mounted TerminalPane (as RightPanel keeps it across sidebar chat switches).
  await renderSamePane('c1', true)
  expect(activeShell()?.textContent).toBe('/tmp/c1')
  const firstId = activeShell()!.dataset['id']
  expect(box.querySelector('.yl-pane__detail')?.textContent).toContain('/tmp/c1')

  // Clicking chat c2 in the sidebar updates `chat` on the same TerminalPane.
  await renderSamePane('c2', false)
  expect(activeShell()?.textContent).toBe('/tmp/c2')
  expect(activeShell()?.dataset['focus']).toBe('false')
  expect(box.querySelector('.yl-pane__detail')?.textContent).toContain('/tmp/c2')
  // Chat c1's shell stays mounted and alive in the background, inactive.
  const firstNode = shellNodes().find((one) => one.dataset['id'] === firstId)
  expect(firstNode).toBeTruthy()
  expect(firstNode?.dataset['active']).toBe('false')
  expect(firstNode?.closest('.yl-term')?.hasAttribute('inert')).toBe(true)

  // Open a second shell in c2, then switch back to c1 and back to c2.
  await act(async () =>
    box.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!.click(),
  )
  expect(box.querySelectorAll('[role="tab"]')).toHaveLength(2)
  const secondC2Id = activeShell()!.dataset['id']

  await renderSamePane('c1', false)
  expect(activeShell()?.dataset['id']).toBe(firstId)
  expect(activeShell()?.textContent).toBe('/tmp/c1')
  // Only c1's single shell is in view, so no tab strip is shown.
  expect(box.querySelectorAll('[role="tab"]')).toHaveLength(0)

  // Returning to c2 restores its selected second shell and clears any stale focus request.
  await renderSamePane('c2', false)
  expect(activeShell()?.dataset['id']).toBe(secondC2Id)
  expect(activeShell()?.dataset['focus']).toBe('false')
  expect(box.querySelectorAll('[role="tab"]')).toHaveLength(2)

  // A worktree checkout chat gets its own shell separate from the main repo chat.
  await renderSamePane('c3', false)
  expect(activeShell()?.textContent).toBe('/tmp/copies/c3')

  // Closing the extra shell in c3 stays on c3's remaining shell, never jumping to another project's.
  await act(async () =>
    box.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!.click(),
  )
  await act(async () => box.querySelector<HTMLButtonElement>('.yl-term-tab__close')!.click())
  expect(activeShell()?.textContent).toBe('/tmp/copies/c3')
  // Switch back to c1: its original shell is still alive.
  await renderSamePane('c1', false)
  expect(activeShell()?.dataset['id']).toBe(firstId)
})

it('ends the shells nobody used in folders left behind, and starts one anew there', async () => {
  const folders = ['a', 'b', 'c', 'd', 'e']
  await list(folders.map((one) => chat(one, { cwd: `/tmp/${one}` })))
  for (const one of folders) {
    await renderSamePane(one)
    // Gone on by keyboard: no key for the shell.
    const init = { key: 'Tab', code: 'Tab', ctrlKey: true, bubbles: true }
    await act(async () => activeShell()!.dispatchEvent(new KeyboardEvent('keydown', init)))
  }
  // The one in view and the last two before it.
  expect(shells()).toEqual(['/tmp/c', '/tmp/d', '/tmp/e'])
  await renderSamePane('a')
  expect(activeShell()?.textContent).toBe('/tmp/a')
  expect(shells()).toEqual(['/tmp/d', '/tmp/e', '/tmp/a'])
})

it.each([
  { key: 'l', code: 'KeyL' },
  { key: '{', code: 'Digit7', ctrlKey: true, altKey: true },
])('keeps a shell $key was typed in, and one that was asked for, however far', async (typed) => {
  const folders = ['a', 'b', 'c', 'd', 'e', 'f']
  await list(folders.map((one) => chat(one, { cwd: `/tmp/${one}` })))
  await renderSamePane('a')
  await act(async () => {
    activeShell()!.dispatchEvent(new KeyboardEvent('keydown', { ...typed, bubbles: true }))
  })
  const typedIn = activeShell()!.dataset['id']
  await renderSamePane('b')
  await act(async () =>
    box.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!.click(),
  )
  for (const one of folders.slice(2)) await renderSamePane(one)
  expect(shells()).toEqual(['/tmp/a', '/tmp/b', '/tmp/b', '/tmp/d', '/tmp/e', '/tmp/f'])
  await renderSamePane('a')
  expect(activeShell()?.dataset['id']).toBe(typedIn)
})

it('cancels delayed terminal focus if the user moves focus while waiting for chat metadata', async () => {
  // Start with a chat whose summary has not arrived yet.
  await list([])
  await renderSamePane('late-chat', true)
  expect(shells()).toEqual([])

  // User focuses a text box outside the terminal while waiting for chat.list.
  const field = document.body.appendChild(document.createElement('textarea'))
  await act(async () => {
    field.focus()
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  })

  // Chat metadata arrives: shell opens in the right folder without stealing focus.
  await list([chat('late-chat', { cwd: '/tmp/late' })])
  expect(activeShell()?.textContent).toBe('/tmp/late')
  expect(activeShell()?.dataset['focus']).toBe('false')
})

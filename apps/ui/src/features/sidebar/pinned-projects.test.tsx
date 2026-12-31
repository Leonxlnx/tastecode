// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ChatSummary, Place } from '@yolren/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  chats: [] as ChatSummary[],
  places: [] as Place[],
  send: vi.fn(),
}))
vi.mock('../../host', async (original) => {
  const real = await original<typeof import('../../host')>()
  return {
    ...real,
    host: { ...real.host, engine: false, available: false, demo: false, send: state.send },
  }
})
vi.mock('../../running', () => ({ drawRunning: () => {} }))
vi.mock('../../chat/store', async (original) => ({
  ...(await original<typeof import('../../chat/store')>()),
  useChats: () => state.chats,
  useChatsKnown: () => true,
}))
vi.mock('./store', async (original) => ({
  ...(await original<typeof import('./store')>()),
  usePlaces: () => state.places,
}))

const { ChatList } = await import('../../ChatList')
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel() {}, finish() {} })

const chat = (id: string, cwd: string): ChatSummary => ({
  id,
  title: id,
  cwd,
  agent: 'codex',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
  pinned: true,
})
const open = vi.fn()
const show = () =>
  render(
    <div className="nd">
      <ChatList selected={null} onSelect={vi.fn()} onNewChat={open} onGone={vi.fn()} />
    </div>,
  )
const projectButtons = () => screen.getAllByRole('button', { name: 'Project options for Site' })
const pick = (name: string) =>
  fireEvent.click(screen.getByText(name, { selector: '.yl-dd__label' }))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})
afterEach(cleanup)

it('offers the folder actions from a single pin and restores the group on unpin', () => {
  state.places = [{ path: '/web', name: 'Site', pinned: false, created: 1 }]
  state.chats = [chat('Home', '/web')]
  show()
  expect(screen.queryByText('No chats yet')).toBeNull()
  expect(screen.queryByText('Projects')).toBeNull()
  expect(screen.getByRole('button', { name: 'Organize chats: Projects' })).toBeDefined()
  const source = projectButtons()[0]!
  fireEvent.click(source)
  expect(source.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(source)
  expect(source.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(source)
  pick('New chat in project')
  expect(open).toHaveBeenCalledWith('/web')
  fireEvent.click(screen.getByRole('button', { name: 'Unpin' }))
  expect(state.send).toHaveBeenCalledWith({ type: 'chat.pin', chat: 'Home', pinned: false })
  expect(screen.getByRole('button', { name: 'Site' }).getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement?.textContent).toContain('Home')
})

it('edits only the chosen project label, then updates every pin for that folder', () => {
  state.places = [{ path: '/www', name: 'Site', pinned: true, created: 1 }]
  state.chats = [chat('Landing', '/www'), chat('Pricing', '/www')]
  show()
  const second = projectButtons()[1]!
  fireEvent.click(second)
  expect(screen.getByText('Unpin project')).toBeDefined()
  pick('Rename')
  const field = screen.getByRole('textbox', { name: 'Project name' })
  expect(field.closest('.yl-crow')).toBe(second.closest('.yl-crow'))
  fireEvent.change(field, { target: { value: 'Storefront' } })
  expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false)
  expect(state.send).toHaveBeenCalledWith({
    type: 'places.rename',
    path: '/www',
    name: 'Storefront',
  })
  expect(screen.getAllByText('Storefront')).toHaveLength(2)
  expect(document.activeElement).toBe(second)
})

it('shows a plain label for a pin without a folder', () => {
  state.places = []
  state.chats = [chat('Notes', '')]
  show()
  expect(screen.getByText('No folder').closest('button')).toBeNull()
  expect(document.querySelector('.yl-cproj')).toBeNull()
})

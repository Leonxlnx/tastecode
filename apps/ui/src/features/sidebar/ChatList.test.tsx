// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ChatSummary } from '@yolren/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatList } from '../../ChatList'
import * as store from '../../chat/store'
import { saveView } from '../../chats'
import { clockWords } from '../../when'

vi.mock('../../host', () => ({ host: { available: true, on: vi.fn(), send: vi.fn() } }))
vi.mock('../../running', () => ({ drawRunning: () => {} }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

const chat = (id: string, state: ChatSummary['state'] = 'idle', unread = false): ChatSummary => ({
  id,
  title: id,
  cwd: 'E:/work/app',
  agent: 'codex',
  created: 1,
  updated: 1,
  state,
  unread,
})

const list = (selected: string | null = null) => (
  <ChatList selected={selected} onSelect={vi.fn()} onNewChat={vi.fn()} onGone={vi.fn()} />
)

// Folded rows stay mounted for the opening animation.
const visible = () =>
  [...document.querySelectorAll('.yl-crow__text')]
    .filter((title) => !title.closest('[inert]'))
    .map((title) => title.textContent)

it('keeps active, unread and selected chats visible and unfolds quiet chats in sort order', () => {
  const chats = [
    chat('a', 'running'),
    chat('b', 'running'),
    chat('c', 'running'),
    chat('d', 'running'),
    chat('e'),
    chat('f', 'running'),
    chat('g', 'idle', true),
    chat('h', 'failed'),
    chat('i', 'waiting'),
    chat('j', 'failed', true),
    chat('k'),
  ]
  vi.spyOn(store, 'useChats').mockReturnValue(chats)
  render(list('k'))
  // What works or waits comes first, and folds away none of those that were in sight before.
  const folded = ['a', 'b', 'c', 'd', 'f', 'i', 'g', 'j', 'k']
  expect(visible()).toEqual(folded)
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
  expect(visible()).toEqual(['a', 'b', 'c', 'd', 'f', 'i', 'e', 'g', 'h', 'j', 'k'])
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
  expect(visible()).toEqual(folded)
})

it('shows an older chat while it runs and until its reply is read', () => {
  const first = ['a', 'b', 'c', 'd'].map((id) => chat(id))
  const summaries = vi.spyOn(store, 'useChats').mockReturnValue([...first, chat('e')])
  const { rerender } = render(list())
  expect(visible()).toHaveLength(4)
  for (const next of [chat('e', 'running'), chat('e', 'idle', true)]) {
    summaries.mockReturnValue([...first, next])
    rerender(list())
    expect(visible()).toHaveLength(5)
    expect(screen.queryByText(/Show .* more/)).toBeNull()
  }
  summaries.mockReturnValue([...first, chat('e')])
  rerender(list())
  expect(visible()).toHaveLength(4)
  expect(screen.getByText('Show 1 more')).toBeTruthy()
})

it.each(['activity', 'date'] as const)(
  'keeps all nine unread chats visible in %s groups',
  (organize) => {
    saveView({ organize, sort: 'created', collapsed: [], more: [] })
    const chats = Array.from({ length: 9 }, (_, i) => chat(String(i), 'idle', true))
    vi.spyOn(store, 'useChats').mockReturnValue(chats)
    render(list())
    expect(visible()).toEqual(chats.map((one) => one.id))
    expect(screen.queryByText(/Show .* more/)).toBeNull()
  },
)

it('says the hour under Yesterday, and the day where no heading does', () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 14, 20), toFake: ['Date'] })
  const at = new Date(2026, 11, 29, 9, 5).getTime()
  vi.spyOn(store, 'useChats').mockReturnValue([{ ...chat('a'), created: at, updated: at }])
  const words = () => {
    render(list())
    const row = document.querySelector('.yl-crow')!.textContent
    cleanup()
    return row
  }
  saveView({ organize: 'date', sort: 'updated', collapsed: [], more: [] })
  expect(words()).toContain(clockWords(at))
  saveView({ organize: 'list', sort: 'updated', collapsed: [], more: [] })
  expect(words()).toContain('Yesterday')
  vi.useRealTimers()
})

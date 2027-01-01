// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const now = vi.hoisted(() => ({ has: true, held: 0 as number | null, showOf: vi.fn() }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../features/memories/memories', () => ({
  useHasMemory: () => now.has,
  useHeldIn: (project: string) => (project === 'E:/work/app' ? now.held : -1),
  showMemoryOf: now.showOf,
}))
vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useCurrentChat: () => 'chat-1',
  useSummary: () => ({
    id: 'chat-1',
    title: 'Offline drafts',
    state: 'idle',
    cwd: 'E:/work/app',
    checkout: 'E:/copies/app-1',
    updated: 0,
  }),
  useChatInfo: () => ({
    setup: { agent: 'claude-code', model: '', effort: '', mode: 'ask' },
    turns: 1,
    worked: 0,
    tokens: { in: 0, out: 0, cached: 0 },
    cost: 0,
    tasks: [],
    files: [],
  }),
}))

const { InfoPane } = await import('./Info')
const show = () => render(<InfoPane active close={() => {}} />)
const row = () => screen.queryByRole('button', { name: /^Memory/ })

beforeEach(() => {
  now.has = true
  now.held = 0
})
afterEach(cleanup)

it('says how many sentences hold in the chat, and opens them at its project', () => {
  now.held = 7
  show()
  expect(row()!.textContent).toBe('Memory7')
  fireEvent.click(row()!)
  // The project's own folder, also for a chat that works in a copy of it.
  expect(now.showOf).toHaveBeenCalledExactlyOnceWith('E:/work/app')
})

it('says so when there are none, and when they are not told to agents', () => {
  show()
  expect(row()!.textContent).toBe('MemoryNone yet')
  cleanup()
  now.held = null
  show()
  expect(row()!.textContent).toBe('MemoryOff')
})

it('has no such row where the server remembers nothing', () => {
  now.has = false
  show()
  expect(row()).toBeNull()
})

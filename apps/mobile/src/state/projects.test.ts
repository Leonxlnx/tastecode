import { expect, it, vi } from 'vitest'
import type { Connection } from '../link/connection'
import { isArchived, Projects, type Session } from './projects'

const quiet = {
  id: 'quiet',
  lifecycle: { state: 'settled', settledAt: 1, reason: 'inactivity' },
} as Session

function computer(settings: () => Promise<unknown>) {
  let open = () => {}
  let pushed = (_: { mode: 'classic' | 'inbox' }) => {}
  const projects = new Projects({
    onOpen: (listener: () => void) => (open = listener),
    onGap: () => {},
    on: (channel: string, listener: typeof pushed) => {
      if (channel === 'sidebar.settings') pushed = listener
    },
    request: vi.fn((method: string) =>
      method === 'sidebar.settings' ? settings() : Promise.resolve({ projects: [] }),
    ),
  } as unknown as Connection)
  return {
    connect: () => open(),
    push: (mode: 'classic' | 'inbox') => pushed({ mode }),
    archived: () => isArchived(quiet, projects.state.get().sidebar),
    projects,
  }
}

it('follows the computer’s own rule for chats that went quiet', async () => {
  const one = computer(() => Promise.resolve({ mode: 'inbox', autoSettleDays: 3 }))
  expect(one.archived()).toBe(false)
  one.connect()
  await vi.waitFor(() => expect(one.archived()).toBe(true))
  one.push('classic')
  expect(one.archived()).toBe(false)
})

it('keeps quiet chats listed when an older computer has no such setting', async () => {
  const one = computer(() => Promise.reject(new Error('Unknown method')))
  one.connect()
  await vi.waitFor(() => expect(one.projects.state.get().status).toBe('ready'))
  expect(one.archived()).toBe(false)
})

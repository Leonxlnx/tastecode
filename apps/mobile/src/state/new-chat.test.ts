import { beforeEach, expect, it, vi } from 'vitest'
import { CHECKOUT_TIMEOUT_MS, startChat, type NewChatChoice } from './new-chat'
import { START_TIMEOUT_MS } from './thread-session'

const { request, session } = vi.hoisted(() => ({
  request: vi.fn(async () => ({ threadId: 'thread' })),
  session: { addLocalMessage: () => 'local', send: async () => undefined },
}))
vi.mock('./app', () => ({
  connection: { request },
  projects: { touch: () => undefined, refreshSoon: () => undefined },
  sessions: { acquire: () => session, release: () => undefined },
}))
vi.mock('./catalog', () => ({ preferences: { read: () => undefined, write: () => undefined } }))

const choice: NewChatChoice = {
  projectPath: '/repo',
  source: { provider: 'codex' },
  model: undefined,
  effort: undefined,
  approval: 'ask',
  isolate: false,
}
beforeEach(() => request.mockClear())

it('waits as long for a private checkout as the computer gives git to write it', async () => {
  await startChat({ ...choice, isolate: true }, 'Go', [])
  expect(CHECKOUT_TIMEOUT_MS).toBeGreaterThan(10 * 60_000)
  expect(request).toHaveBeenNthCalledWith(
    1,
    'thread.start',
    expect.objectContaining({ isolate: true }),
    CHECKOUT_TIMEOUT_MS,
  )

  // Without one it waits as long as for any start of an agent.
  request.mockClear()
  await startChat(choice, 'Go', [])
  expect(request).toHaveBeenNthCalledWith(1, 'thread.start', expect.anything(), START_TIMEOUT_MS)
})

// @vitest-environment happy-dom
import type { Agent, AgentAccount, HostMessage } from '@yolren/contracts'
import { beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  hear: undefined as ((message: unknown) => void) | undefined,
  tellNote: vi.fn(),
  untell: vi.fn(),
}))
vi.mock('./host', () => ({
  host: {
    available: true,
    engine: true,
    demo: false,
    send: () => {},
    on: (listener: (message: unknown) => void) => {
      fake.hear = listener
      return () => {}
    },
  },
}))
vi.mock('./features/notify/tell', () => ({
  tellNote: fake.tellNote,
  untell: fake.untell,
  knowSpent: () => {},
}))
await import('./agents')

const roster = async (standing: AgentAccount['standing']) => {
  const account: AgentAccount = {
    id: 'work',
    builtIn: false,
    signedIn: true,
    email: 'someone@example.com',
    limits: [],
    standing,
  }
  const agent: Agent = {
    id: 'claude-code',
    name: 'Claude Code',
    installed: true,
    active: 'work',
    chosen: 'work',
    accounts: [account],
  }
  fake.hear!({ type: 'agents.state', agents: [agent], complete: true } as unknown as HostMessage)
  await new Promise((done) => setTimeout(done))
}
beforeEach(() => {
  fake.tellNote.mockClear()
  fake.untell.mockClear()
})

it('tells of a full limit by the account’s name as everywhere, and leads to its page', async () => {
  await roster('ready')
  await roster('spent')
  expect(fake.tellNote).toHaveBeenCalledOnce()
  const note = fake.tellNote.mock.lastCall![0]
  expect(note.tag).toBe('at:accounts:claude-code/work')
  // The first part of its address, as in the switcher and on Accounts; never the whole of it.
  expect(note.body).toMatch(/^someone has reached its /)
  await roster('ready')
  expect(fake.untell).toHaveBeenCalledExactlyOnceWith(note.tag)
})

// @vitest-environment happy-dom
// A turn that failed asks whether its account is at its limit, also right after a start, when
// nobody has read the limits yet.
import type { Agent, AgentLimit, HostMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  hear: undefined as ((message: unknown) => void) | undefined,
  send: vi.fn(),
}))
vi.mock('./host', () => ({
  host: {
    available: true,
    engine: true,
    demo: false,
    send: fake.send,
    on: (listener: (message: unknown) => void) => {
      fake.hear = listener
      return () => {}
    },
  },
}))
const { agentsNow, useAccountOut } = await import('./agents')

const FULL: AgentLimit = {
  id: 'five_hour',
  label: '5-hour',
  percent: 100,
  kind: 'session',
  resetsAt: Date.now() + 3_600_000,
}
const roster = async (limits: AgentLimit[]) => {
  const agent: Agent = {
    id: 'claude-code',
    name: 'Claude Code',
    installed: true,
    active: 'work',
    chosen: 'work',
    accounts: [
      {
        id: 'work',
        builtIn: false,
        signedIn: true,
        limits,
        standing: limits.length > 0 ? 'held' : 'unknown',
      },
    ],
  }
  await act(async () => {
    fake.hear!({ type: 'agents.state', agents: [agent], complete: true } as unknown as HostMessage)
    // Drawn once the agents' marks are in.
    await vi.waitFor(() => expect(agentsNow().agents).toEqual([agent]))
  })
}
const reads = () => fake.send.mock.calls.filter(([message]) => message.type === 'agents.readLimits')

function Turn({ failed }: { failed: boolean }) {
  return useAccountOut('claude-code', undefined, failed) ? 'at its limit' : 'failed'
}
let root: Root
const host = document.createElement('div')
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  fake.send.mockClear()
  root = createRoot(host)
})
afterEach(() => act(() => root.unmount()))

it('asks once for limits nobody has read yet, and then says whether the account is full', async () => {
  await roster([])
  act(() => root.render(<Turn failed />))
  expect(reads()).toEqual([[{ type: 'agents.readLimits', agent: 'claude-code', account: 'work' }]])
  expect(host.textContent).toBe('failed')

  // Another roster without them asks no second time.
  await roster([])
  expect(reads()).toHaveLength(1)

  await roster([FULL])
  expect(host.textContent).toBe('at its limit')
  expect(reads()).toHaveLength(1)
})

it('asks for nothing where the turn did not fail, or the limits are known', async () => {
  await roster([])
  act(() => root.render(<Turn failed={false} />))
  await roster([FULL])
  act(() => root.render(<Turn failed />))
  expect(host.textContent).toBe('at its limit')
  expect(reads()).toHaveLength(0)
})

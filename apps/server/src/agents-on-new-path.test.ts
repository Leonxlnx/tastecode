import type { ProviderStatus } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import { agentsOnNewPath } from './agents-on-new-path.js'

const status = (id: ProviderStatus['id'], over: Partial<ProviderStatus> = {}): ProviderStatus => ({
  id,
  displayName: id,
  installed: true,
  auth: 'unknown',
  source: { kind: 'direct' } as unknown as ProviderStatus['source'],
  ...over,
})

async function run(told: ProviderStatus[], now: ProviderStatus[]) {
  const order: string[] = []
  const changed = vi.fn<() => void>()
  await agentsOnNewPath({
    look: async () => {
      order.push('look')
      return now
    },
    forget: () => void order.push('forget'),
    told: () => told,
    changed,
  })
  // What was looked up with the old PATH, and a look still under way with it, must not answer.
  expect(order).toEqual(['look', 'forget', 'look'])
  return changed.mock.calls.length
}

describe('agents in a folder that only the login shell knows', () => {
  it('are told to a window that listed them as missing', async () => {
    expect(await run([status('codex', { installed: false })], [status('codex')])).toBe(1)
    expect(
      await run([status('acp', { version: 'One' })], [status('acp', { version: 'One, Two' })]),
    ).toBe(1)
  })

  it('say nothing where nothing is new, or no window has asked yet', async () => {
    expect(await run([status('codex')], [status('codex', { version: '1.2.3' })])).toBe(0)
    expect(await run([], [status('codex')])).toBe(0)
  })
})

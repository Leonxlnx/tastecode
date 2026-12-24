import { expect, it } from 'vitest'
import { BackgroundLedger } from './background-ledger.js'

/** A ledger as a restart makes it: from what the one before had written. */
const restarted = (saved: string | undefined, goesOn: readonly string[] = []) =>
  new BackgroundLedger({
    read: () => saved,
    write: () => {},
    exists: () => true,
    goesOn: () => goesOn,
    changed: () => {},
    log: () => {},
  })

it('counts what a restart ended as lost, but not the sub-agents that go on after it', () => {
  let saved: string | undefined
  const before = new BackgroundLedger({
    read: () => undefined,
    write: (value) => (saved = value),
    exists: () => true,
    changed: () => {},
    log: () => {},
  })
  before.set('chat', 'process', [{ id: 'c1', kind: 'command', description: 'Tests' }])
  before.set('chat', 'subagents', [
    { id: 'a1', kind: 'agent', description: 'Tests' },
    { id: 'a2', kind: 'agent', description: 'Tests' },
    { id: 'a3', kind: 'agent', description: 'Review' },
  ])
  before.end()

  expect(restarted(saved).takeLost('chat')).toHaveLength(4)
  expect(restarted(saved, ['Tests', 'Review']).takeLost('chat')).toEqual([
    { name: 'Tests' },
    { name: 'Tests', reported: true },
  ])
})

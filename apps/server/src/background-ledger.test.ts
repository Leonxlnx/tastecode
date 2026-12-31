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

it('counts a workflow as one agent, and says how many of them are workflows', () => {
  const ledger = restarted(undefined)
  const work = [{ id: 'a1', kind: 'agent' as const, description: 'Review' }]
  ledger.set('chat', 'process', work)
  expect(ledger.running('chat')).toMatchObject({ agents: 1, commands: 0 })
  expect(ledger.running('chat')).not.toHaveProperty('workflows')
  ledger.set('chat', 'process', [{ ...work[0]!, workflow: true }])
  expect(ledger.running('chat')).toMatchObject({ agents: 1, workflows: 1, commands: 0 })
})

it('tells the work this start found running from what was lost before it', () => {
  let saved: string | undefined = JSON.stringify({
    ran: { running: [{ name: 'Tests' }] },
    helped: { running: [{ name: 'Review', reported: true }] },
    older: { lost: [{ name: 'Build' }] },
  })
  const start = (goesOn: readonly string[] = []) =>
    new BackgroundLedger({
      read: () => saved,
      write: (value) => (saved = value),
      exists: () => true,
      goesOn: () => goesOn,
      changed: () => {},
      log: () => {},
    })
  const first = start(['Review'])
  expect(first.endedAtStart()).toEqual(['ran'])
  expect([first.lostOfAgent('ran'), first.lostOfAgent('older')]).toEqual([true, true])
  expect(first.lostOfAgent('helped')).toBe(false)
  // The next start knows it as lost for long, though nothing else was written meanwhile, and
  // still finds the sub-agent that went on.
  const second = start()
  expect(second.endedAtStart()).toEqual([])
  expect(second.lost('ran')).toEqual({ count: 1, names: ['Tests'] })
  expect(second.lost('helped')).toEqual({ count: 1, names: ['Review'] })
})

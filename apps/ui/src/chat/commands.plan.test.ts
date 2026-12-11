import { describe, expect, it } from 'vitest'
import { commandsFor, ownCommand } from './commands'

describe('/plan', () => {
  it('is offered only where the agent in use can plan, in place of the agent’s own', () => {
    const theirs = [{ name: 'plan', description: 'Their plan mode' }]
    const offered = commandsFor(theirs, true, { plan: true }).filter((one) => one.name === 'plan')
    expect(offered).toEqual([expect.objectContaining({ name: 'plan', own: true })])
    expect(commandsFor(theirs, true, {}).some((one) => one.name === 'plan')).toBe(false)
  })

  it('runs as the box’s own command only where it is offered', () => {
    expect(ownCommand('/plan', true, { plan: true })).toEqual({ name: 'plan', rest: '' })
    expect(ownCommand('/plan', false, { plan: true })).toEqual({ name: 'plan', rest: '' })
    expect(ownCommand('/plan', true, {})).toBeNull()
  })
})

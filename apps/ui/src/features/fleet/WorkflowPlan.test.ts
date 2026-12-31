import { FleetPlanSchema, type FleetState } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import {
  devicesOf,
  draftOf,
  findStep,
  groupsOf,
  offerKey,
  offersFor,
  offersOf,
  planOf,
  problemOf,
  projectAt,
  tidySteps,
  type DraftStep,
} from './WorkflowPlan'
import { fleet, laptop, studio } from './Workflow.test-support'

const state = fleet()
const [unit, review] = offersOf(state) as [
  ReturnType<typeof offersOf>[number],
  ReturnType<typeof offersOf>[number],
]
const step = (extra: Partial<DraftStep> = {}): DraftStep => ({ ...draftOf(unit, 0), ...extra })

describe('what can be run', () => {
  it('is what the devices this one sends to offer, never a device that sends here', () => {
    expect(devicesOf(state).map((peer) => peer.name)).toEqual(['Studio'])
    expect(offersOf(state).map(({ target }) => target.name)).toEqual(['Unit tests', 'Review'])
  })

  it('has a key of its own for each, whatever signs a device puts into its names', () => {
    expect(offerKey('a/b', 'c')).not.toBe(offerKey('a', 'b/c'))
  })

  it('lists the targets of the same project first', () => {
    const other = { ...studio.targets[1]!, project: 'shop' }
    const mixed = fleet({
      peers: [{ ...studio, targets: [{ ...studio.targets[0]!, project: 'api' }, other] }, laptop],
    })
    expect(offersFor(mixed, 'Shop').map(({ target }) => target.name)).toEqual([
      'Review',
      'Unit tests',
    ])
  })
})

describe('a step', () => {
  it('is stale once its target has another version, and is not swapped for it', () => {
    const old = step({ version: 'v0' })
    expect(findStep(state, old).state).toBe('changed')
    expect(problemOf(state, planOf(state, 'x', '/w/shop', [old]).steps)).toBe(
      'Unit tests changed on Studio since step 1 was set up.',
    )
    expect(planOf(state, 'x', '/w/shop', [old]).steps[0]!.version).toBe('v0')
  })

  it('may be on a device that is offline, but not on one that is gone', () => {
    const away = (extra: Partial<FleetState['peers'][number]>) =>
      fleet({ peers: [{ ...studio, online: false, ...extra }] })
    expect(problemOf(away({}), [step()])).toBeNull()
    expect(problemOf(away({ targets: [] }), [step()])).toBeNull()
    expect(problemOf(fleet({ peers: [] }), [step()])).toMatch(/no longer paired/)
    expect(problemOf(fleet({ peers: [{ ...studio, targets: [] }] }), [step()])).toMatch(
      /no longer offers/,
    )
  })

  it('on an agent needs a prompt, and one on a check sends none', () => {
    const agent = { ...draftOf(review, 1), prompt: ' ' }
    expect(problemOf(state, planOf(state, 'x', '/w/shop', [agent]).steps)).toMatch(/needs a prompt/)
    const plan = planOf(state, 'x', '/w/shop', [
      step({ prompt: 'left over' }),
      { ...agent, prompt: ' Look at it ' },
    ])
    expect(plan.steps.map((one) => one.prompt)).toEqual([undefined, 'Look at it'])
    expect(FleetPlanSchema.safeParse(plan).success).toBe(true)
  })
})

describe('the order', () => {
  it('starts a group at each step that does not join the one before it', () => {
    const steps = [{ id: 1 }, { id: 2, parallel: true }, { id: 3 }, { id: 4, parallel: true }]
    expect(groupsOf(steps).map((group) => group.map((one) => one.id))).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it('has a first step that joins nothing, and asks only at the start of a group', () => {
    const tidy = tidySteps([
      step({ parallel: true, ask: true }),
      step({ key: 1, parallel: true, ask: true }),
    ])
    expect(tidy.map(({ parallel, ask }) => ({ parallel, ask }))).toEqual([
      { parallel: false, ask: true },
      { parallel: true, ask: false },
    ])
  })
})

it('finds a Windows project whatever its case and slashes, and others only exactly', () => {
  const projects = [
    { path: 'E:\\work\\Shop', name: 'Shop' },
    { path: '/w/shop', name: 'shop' },
  ]
  const both = fleet({ projects })
  expect(projectAt(both, null, 'e:/work/shop/')?.name).toBe('Shop')
  expect(projectAt(both, '/w/Shop')).toBeUndefined()
  expect(projectAt(both, '/elsewhere', '/w/shop/')?.name).toBe('shop')
})

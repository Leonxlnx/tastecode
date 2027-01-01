// @vitest-environment happy-dom
import type { FleetAction, FleetAnswer, FleetState, FleetWorkflow } from '@harness/contracts'
import { FleetActionSchema } from '@harness/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { choiceIn, chosenIn, pickIn } from '../../settings/Form.test-support'
import { BASE, fleet, laptop, studio } from './Workflow.test-support'

const fake = vi.hoisted(() => ({
  state: null as unknown,
  asked: [] as unknown[],
  answer: (_action: unknown): unknown => ({}),
}))
vi.mock('./store', () => ({
  useFleet: () => fake.state,
  fleetAction: async (action: unknown) => {
    fake.asked.push(action)
    return { state: fake.state, ...((await fake.answer(action)) as object) }
  },
}))
vi.mock('../../workspace', () => ({
  useWorkspace: () => ({}),
  projectOf: () => ({ id: '/w/shop', name: 'shop' }),
  allProjects: () => [],
}))
// The spinner paints in a worker, which the test page has none of.
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Settings', () => ({
  Heading: ({ title }: { title: string }) => <h2>{title}</h2>,
  Field: ({
    label,
    value,
    onChange,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
  }) => <input aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />,
  Toggle: ({
    label,
    on,
    onChange,
  }: {
    label: string
    on: boolean
    onChange: (on: boolean) => void
  }) => (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      {label}
    </button>
  ),
}))

const { FleetWorkflows } = await import('./FleetWorkflows')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const saved: FleetWorkflow = {
  id: 'w1',
  name: 'Before a pull request',
  projectPath: '/w/shop',
  steps: [
    { peerId: 'p1', targetId: 't1', version: 'v1' },
    { peerId: 'p1', targetId: 't2', version: 'v1', prompt: 'Review it', ask: true },
  ],
}

HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}
// The menus glide their highlight, which the test page can't.
Element.prototype.animate ??= (() => ({ cancel: () => {}, finished: Promise.resolve() })) as never

let root: Root
let el: HTMLElement
const draw = (state: FleetState | null) => {
  fake.state = state
  return act(async () => root.render(<FleetWorkflows />))
}
const button = (label: string) => {
  const found = [...el.querySelectorAll('button')].filter((one) =>
    one.textContent?.trim().startsWith(label),
  )
  if (!found.length) throw new Error(`no button ${label} in ${el.textContent}`)
  return found.at(-1)!
}
/** The saved workflow's row, opened: folded, its buttons can't be reached. */
const unfold = () => press(saved.name)
const press = (label: string) => act(async () => button(label).click())
/** A file's tick, found by its path. */
const box = (label: string) => {
  const row = [...el.querySelectorAll('label')].find((one) => one.textContent === label)
  if (!row) throw new Error(`no box ${label} in ${el.textContent}`)
  return row.querySelector<HTMLInputElement>('input[type=checkbox]')!
}
const tick = (label: string) => act(async () => box(label).click())
const type = (field: HTMLElement, value: string) =>
  act(async () => {
    const proto = Object.getPrototypeOf(field) as object
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(
      new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    )
  })
const step = (number: number) => el.querySelector<HTMLElement>(`[aria-label="Step ${number}"]`)!
const asked = <Op extends FleetAction['op']>(op: Op) =>
  (fake.asked as FleetAction[]).filter(
    (action): action is Extract<FleetAction, { op: Op }> => action.op === op,
  )

const scan: FleetAnswer['scan'] = {
  base: BASE,
  tracked: ['src/cart.ts', 'src/pay.ts'],
  untracked: ['notes.txt'],
  excluded: ['.env'],
}

beforeEach(() => {
  fake.asked = []
  fake.answer = (action) => ((action as FleetAction).op === 'scan' ? { scan } : {})
  el = document.createElement('div')
  // The menus open inside the app's root.
  el.className = 'nd'
  document.body.append(el)
  root = createRoot(el)
})
afterEach(() => {
  act(() => root.unmount())
  el.remove()
})

describe('the workflows', () => {
  it('are not there before this device can send work to another', async () => {
    await draw(null)
    expect(el.innerHTML).toBe('')
    await draw(fleet({ peers: [laptop] }))
    expect(el.innerHTML).toBe('')
    await draw(fleet({ peers: [{ ...studio, targets: [] }] }))
    expect(el.textContent).toContain('Your computers offer nothing to run yet')
    expect(button('New workflow').disabled).toBe(true)
  })

  it('are built in steps that run together, one after another, or once you say so', async () => {
    await draw(fleet())
    await press('New workflow')
    await type(el.querySelector('[aria-label="Name"]')!, 'Nightly')
    // The project the app is on, and the first target its devices offer.
    expect(chosenIn(el, 'Project')).toBe('shop')
    await press('Add a step')
    await press('Add a step')
    await pickIn(step(2), 'When', 'Together with step 1')
    expect(() => choiceIn(step(2), 'Before it')).toThrow()
    await pickIn(step(3), 'Runs', 'Review')
    expect(button('Add').disabled).toBe(true)
    expect(step(3).querySelector('textarea')!.placeholder).toContain(
      'what the steps before it found',
    )
    await type(step(3).querySelector('textarea')!, 'Review it')
    await pickIn(step(3), 'Before it', 'Asks me first')
    expect(step(3).textContent).toContain('Studio approves each run')
    await pickIn(el, 'Starts', 'Every day')
    await type(el.querySelector('[aria-label="Time"]')!, '')
    expect(button('Add').disabled).toBe(true)
    await type(el.querySelector('[aria-label="Time"]')!, '07:30')
    await press('Add')
    expect(asked('save')).toEqual([
      {
        op: 'save',
        daily: '07:30',
        plan: {
          name: 'Nightly',
          projectPath: '/w/shop',
          steps: [
            { peerId: 'p1', targetId: 't1', version: 'v1' },
            { peerId: 'p1', targetId: 't1', version: 'v1', parallel: true },
            { peerId: 'p1', targetId: 't2', version: 'v1', prompt: 'Review it', ask: true },
          ],
        },
      },
    ])
    expect(FleetActionSchema.safeParse(asked('save')[0]).success).toBe(true)
    // It folds away (Fold.tsx).
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 280)))
    expect(el.querySelector('form')).toBeNull()
  })

  it('have at most twelve steps', async () => {
    await draw(fleet())
    await press('New workflow')
    for (let i = 1; i < 12; i += 1) await press('Add a step')
    expect(step(12)).not.toBeNull()
    expect(() => button('Add a step')).toThrow()
  })

  it('keep the form and the reason when a save is refused', async () => {
    await draw(fleet())
    await press('New workflow')
    await type(el.querySelector('[aria-label="Name"]')!, 'Nightly')
    fake.answer = () => Promise.reject(new Error('Studio is not paired.'))
    await press('Add')
    expect(el.querySelector('[role=alert]')?.textContent).toBe('Studio is not paired.')
    expect(button('Add').disabled).toBe(false)
  })

  it('edits a workflow atomically under its original id', async () => {
    await draw(fleet({ workflows: [saved] }))
    await unfold()
    await press('Edit')
    await press('Save')
    expect(asked('save')[0]!.id).toBe(saved.id)
    expect(asked('remove')).toHaveLength(0)
  })

  it('requires an explicit action before enabling a local webhook', async () => {
    await draw(fleet({ workflows: [saved] }))
    await unfold()
    await press('Webhook…')
    expect(asked('webhook')).toEqual([])
    await press('Enable webhook')
    expect(asked('webhook')).toEqual([{ op: 'webhook', id: saved.id, enabled: true }])
  })

  it('say when a daily one was last tried, not that it ran', async () => {
    await draw(fleet({ workflows: [{ ...saved, daily: '09:00', lastDate: '2026-12-23' }] }))
    expect(el.textContent).toContain('no uncommitted edits. Last tried on 2026-12-23.')
  })

  it('are removed once asked again', async () => {
    await draw(fleet({ workflows: [saved] }))
    await unfold()
    await press('Remove')
    expect(fake.asked).toEqual([])
    await press('Remove')
    expect(fake.asked).toEqual([{ op: 'remove', id: 'w1' }])
  })
})

describe('running one', () => {
  const open = async () => {
    await draw(fleet({ workflows: [saved] }))
    await unfold()
    await press('Run…')
  }

  it('shows the commit and the edits, new files unticked, and sends nothing by itself', async () => {
    await open()
    expect(fake.asked).toEqual([{ op: 'scan', projectPath: '/w/shop' }])
    expect(el.textContent).toContain('Runs on commit a1b2c3d')
    expect(box('src/cart.ts').checked).toBe(true)
    expect(box('notes.txt').checked).toBe(false)
    expect(el.textContent).toContain('1 file never sent')
    expect(() => box('.env')).toThrow()
    expect(button('Run with').textContent).toBe('Run with 2 files')
  })

  it('sends the files ticked and the base they were read on', async () => {
    await open()
    await tick('src/pay.ts')
    await tick('notes.txt')
    // Read again, the ticks stay.
    await press('Look again')
    await press('Run with')
    const [start] = asked('start')
    expect(start).toEqual({
      op: 'start',
      requestId: expect.any(String),
      plan: { name: saved.name, projectPath: '/w/shop', steps: saved.steps },
      files: ['src/cart.ts', 'notes.txt'],
      base: BASE,
    })
    expect(FleetActionSchema.safeParse(start).success).toBe(true)
    expect(el.textContent).toContain('Started.')
  })

  it('is a new request each time, and the same one only when it is tried again', async () => {
    await open()
    fake.answer = (action) =>
      (action as FleetAction).op === 'scan' ? { scan } : Promise.reject(new Error('No answer.'))
    await press('Run with')
    expect(el.querySelector('[role=alert]')?.textContent).toBe('No answer.')
    await press('Run with')
    await tick('notes.txt')
    fake.answer = (action) => ((action as FleetAction).op === 'scan' ? { scan } : {})
    await press('Run with')
    await press('Run…')
    await press('Run with')
    const ids = asked('start').map((start) => start.requestId)
    expect(ids[1]).toBe(ids[0])
    expect(new Set(ids).size).toBe(3)
  })

  it('cannot start while the files could not be read', async () => {
    fake.answer = () => Promise.reject(new Error('Not a git repository.'))
    await open()
    expect(el.textContent).toContain('Not a git repository.')
    await act(async () => [...el.querySelectorAll<HTMLElement>('.yl-set__submit')].at(-1)!.click())
    expect(asked('start')).toEqual([])
  })

  it('waits for you when a target changed, and takes the new version once you say so', async () => {
    const changed = {
      ...studio,
      targets: [{ ...studio.targets[0]!, version: 'v2' }, studio.targets[1]!],
    }
    await draw(fleet({ workflows: [saved], peers: [changed] }))
    expect(el.textContent).toContain('Needs a change')
    await unfold()
    expect(button('Run…').disabled).toBe(true)
    await press('Edit')
    expect(button('Save').disabled).toBe(true)
    await press('Use it as it is now')
    await press('Save')
    expect(asked('save')[0]!.plan.steps[0]!.version).toBe('v2')
  })
})

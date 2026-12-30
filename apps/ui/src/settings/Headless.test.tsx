// @vitest-environment happy-dom
import type { FleetAction, FleetAnswer, FleetState } from '@harness/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  fleet: null as unknown,
  sent: [] as unknown[],
  refuse: '',
  copied: [] as string[],
  copyFails: false,
}))

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../features/fleet/store', () => ({
  useFleet: () => fake.fleet,
  fleetAction: async (action: FleetAction): Promise<FleetAnswer> => {
    fake.sent.push(action)
    if (fake.refuse) throw new Error(fake.refuse)
    return { state: fake.fleet as FleetState }
  },
}))
vi.mock('../features/fleet/FleetWorkflows', () => ({ FleetWorkflows: () => <p>[workflows]</p> }))
vi.mock('../features/fleet/FleetJobs', () => ({ FleetJobs: () => <p>[jobs]</p> }))
vi.mock('../clipboard', () => ({
  copyText: async (words: string) => {
    if (fake.copyFails) throw new Error('No clipboard')
    fake.copied.push(words)
  },
}))

const { Devices } = await import('./Devices')
const { closeInnermost } = await import('./escape')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}
// The menus glide their highlight, which the test page can't.
Element.prototype.animate ??= (() => ({ cancel: () => {}, finished: Promise.resolve() })) as never

type Peer = FleetState['peers'][number]
type Target = Peer['targets'][number]
const target = (extra: Partial<Target> = {}): Target => ({
  id: 't1',
  name: 'Unit tests',
  project: 'site',
  projectId: 'p1',
  kind: 'check',
  minutes: 10,
  autoApprove: true,
  version: 'v1',
  detail: 'pnpm',
  ...extra,
})
const review = () =>
  target({ id: 't2', name: 'Review', kind: 'agent', version: 'v2', detail: 'codex' })
const worker = (extra: Partial<Peer> = {}): Peer => ({
  id: 'box',
  name: 'Build box',
  direction: 'outgoing',
  online: true,
  platform: 'linux',
  targets: [],
  host: {
    projects: [{ id: 'p1', name: 'site' }],
    providers: [
      { id: 'codex', name: 'Codex' },
      { id: 'claude-code', name: 'Claude Code' },
    ],
  },
  ...extra,
})
const fleet = (peers: Peer[], extra: Partial<FleetState> = {}): FleetState => ({
  name: 'Studio',
  enabled: false,
  address: '',
  port: 0,
  addresses: [],
  peers,
  projects: [],
  shares: [],
  jobs: [],
  workflows: [],
  ...extra,
})

let root: Root
let el: HTMLElement
const draw = async (state: FleetState) => {
  fake.fleet = state
  await act(async () => root.render(<Devices key="page" {...{ at: Math.random() }} />))
}
const host = (id = 'box') => el.querySelector<HTMLElement>(`[data-headless="${id}"]`)!
const text = () => el.textContent ?? ''
const nameOf = (one: Element) => (one.getAttribute('aria-label') ?? one.textContent ?? '').trim()
const button = (label: string, within: Element = el) => {
  const found = [...within.querySelectorAll('button')].find((one) => nameOf(one).startsWith(label))
  if (!found) throw new Error(`No button "${label}"`)
  return found
}
const press = (label: string, within?: Element) =>
  act(async () => button(label, within ?? el).click())
const row = (id: string) => el.querySelector<HTMLElement>(`[data-target="${id}"]`)!
const field = <T extends HTMLElement = HTMLInputElement>(label: string) => {
  const found = [...el.querySelectorAll('label')].find((one) =>
    one.querySelector('.yl-np__label')?.textContent?.startsWith(label),
  )
  const input = found?.querySelector<T>('input, textarea, select')
  if (!input) throw new Error(`No field "${label}"`)
  return input
}
const type = (label: string, value: string) =>
  act(async () => {
    const input = field(label)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(
      new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
    )
  })
/** Opens the row that says which kind it is, and picks the other. */
const choose = async (kind: string) => {
  await act(async () => el.querySelector<HTMLElement>('form [aria-label^="Kind: "]')!.click())
  await act(async () =>
    [...el.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((one) => one.textContent === kind)!
      .click(),
  )
}
const submitOf = (form: string) =>
  el.querySelector<HTMLButtonElement>(`form[aria-label="${form}"] [type="submit"]`)!
const ADD = 'Add a check or an agent on Build box'
/** Until what closed has folded away (Fold.tsx). */
const folded = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 280)))

beforeEach(() => {
  Object.assign(fake, { fleet: null, sent: [], refuse: '', copied: [], copyFails: false })
  localStorage.clear()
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

describe('Settings › Devices: setting up a computer without a screen', () => {
  const setup = () => el.querySelector('.f-dev-setup')!.closest('.yl-acc')!

  it('keeps the steps folded away, and out of the keyboard’s way, until asked for', async () => {
    await draw(fleet([]))
    expect(el.querySelector('.f-dev-setup')).toBeNull()
    await press('Set up a computer without a screen')
    expect(setup().hasAttribute('inert')).toBe(false)
    expect(setup().textContent).toContain('Only link computers you trust.')
    expect(setup().textContent).toContain('can run any program there')
    expect(setup().textContent).toContain('minutes. syntax-host invite makes another.')
    await act(async () => void closeInnermost())
    expect(setup().hasAttribute('inert')).toBe(true)
    expect(fake.sent).toEqual([])
  })

  it('copies each command, and says when it couldn’t', async () => {
    await draw(fleet([]))
    await press('Set up a computer without a screen')
    await press('Copy the install command')
    await press('Copy the start command')
    expect(fake.copied).toEqual([
      'npm install -g ./syntax-host.tgz',
      'syntax-host start --allow-control --background --invite',
    ])
    expect(nameOf(button('Copied the start command'))).toBe('Copied the start command')
    fake.copyFails = true
    await press('Copied the install command')
    expect(button('Not copied the install command').textContent).toBe('Not copied')
  })
})

describe('Settings › Devices: a computer controlled from here', () => {
  it('has a part of its own only for one that allows it', async () => {
    await draw(fleet([worker({ id: 'pc', name: 'Office', host: undefined, targets: [target()] })]))
    expect(host('pc')).toBeNull()
    expect(text()).toContain('1 shared')
    await draw(fleet([]))
    await folded()
    await draw(fleet([worker({ targets: [target(), target({ id: 'x', projectId: undefined })] })]))
    expect(text()).toContain('2 set up')
    expect(text()).toContain('Project there: site')
    expect(text()).toContain('the last commit of a project there')
    expect(text()).toContain('use Checks in a chat')
    expect(row('t1')).not.toBeNull()
    expect(row('x')).toBeNull()
    expect(el.querySelectorAll('.f-dev-target')).toHaveLength(1)
  })

  it('sets up a check from a program and its arguments', async () => {
    await draw(fleet([worker()]))
    expect(host().textContent).toContain('Nothing to run there yet.')
    await press('New check or agent')
    expect(field('Project on Build box').value).toBe('p1')
    expect(host().querySelector('form')?.textContent).toContain('as the user who started it there')
    await type('Name', ' Unit tests ')
    expect(submitOf(ADD).disabled).toBe(true)
    await type('Program', 'pnpm')
    await type('Arguments', 'test\n--filter\na b; rm -rf\n')
    for (const minutes of ['0', '181', '1.5', '']) {
      await type('Time limit', minutes)
      expect(submitOf(ADD).disabled, minutes).toBe(true)
    }
    await type('Time limit', '15')
    fake.refuse = 'The computer refused it.'
    await act(async () => submitOf(ADD).click())
    expect(host().querySelector('[role="alert"]')?.textContent).toBe('The computer refused it.')
    expect(field('Program').value).toBe('pnpm')
    fake.refuse = ''
    fake.sent = []
    await act(async () => submitOf(ADD).click())
    expect(fake.sent).toEqual([
      {
        op: 'configure',
        peerId: 'box',
        projectId: 'p1',
        name: 'Unit tests',
        minutes: 15,
        recipe: { kind: 'check', executable: 'pnpm', args: ['test', '--filter', 'a b; rm -rf'] },
      },
    ])
    await folded()
    expect(submitOf(ADD)).toBeNull()
  })

  it('sets up an agent from those there, with a model only when one is typed', async () => {
    await draw(fleet([worker()]))
    await press('New check or agent')
    await choose('Agent')
    await type('Name', 'Review')
    expect(field('Agent').value).toBe('')
    expect(submitOf(ADD).disabled).toBe(true)
    await type('Agent', 'claude-code')
    await act(async () => submitOf(ADD).click())
    await press('New check or agent')
    await choose('Agent')
    await type('Name', 'Review')
    await type('Agent', 'codex')
    await type('Model ID', ' gpt-5.5 ')
    await act(async () => submitOf(ADD).click())
    expect(fake.sent).toMatchObject([
      { recipe: { kind: 'agent', provider: 'claude-code' } },
      { recipe: { kind: 'agent', provider: 'codex', model: 'gpt-5.5' } },
    ])
    expect(fake.sent[0]).not.toHaveProperty('recipe.model')
  })

  it('never guesses the project, and asks again for one that went away', async () => {
    const two = [
      { id: 'p1', name: 'site' },
      { id: 'p2', name: 'api' },
    ]
    const having = (projects: typeof two) => fleet([worker({ host: { projects, providers: [] } })])
    await draw(having(two))
    await press('New check or agent')
    expect(field('Project on Build box').value).toBe('')
    await type('Project on Build box', 'p2')
    await type('Name', 'Tests')
    await type('Program', 'pnpm')
    expect(submitOf(ADD).disabled).toBe(false)
    await draw(having([two[0]!]))
    expect(field('Project on Build box').value).toBe('')
    expect(submitOf(ADD).disabled).toBe(true)
    await choose('Agent')
    expect(host().textContent).toContain('Install an agent on Build box')
  })

  it('runs a check at one press and says where its result is', async () => {
    await draw(fleet([worker({ targets: [target()] })]))
    await press('Run Unit tests')
    expect(fake.sent).toEqual([
      {
        op: 'startHost',
        peerId: 'box',
        targetId: 't1',
        version: 'v1',
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    ])
    expect(row('t1').querySelector('[role="status"]')?.textContent).toContain(
      'Started on Build box.',
    )
  })

  it('keeps the request’s id when the same run is sent again after an error', async () => {
    await draw(fleet([worker({ targets: [target()] })]))
    fake.refuse = 'No answer.'
    await press('Run Unit tests')
    expect(row('t1').querySelector('[role="alert"]')?.textContent).toBe('No answer.')
    fake.refuse = ''
    await press('Run Unit tests')
    await press('Run Unit tests')
    const ids = (fake.sent as { requestId: string }[]).map((one) => one.requestId)
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
  })

  it('asks for an agent’s task before it starts', async () => {
    vi.useFakeTimers()
    try {
      await draw(fleet([worker({ targets: [review()] })]))
      await press('Run Review')
      expect(fake.sent).toEqual([])
      await act(async () => vi.advanceTimersByTime(100))
      expect(document.activeElement).toBe(field('Task'))
      await type('Task', '   ')
      expect(submitOf('Run Review').disabled).toBe(true)
      await type('Task', ' Fix the tests ')
      await act(async () => submitOf('Run Review').click())
      expect(fake.sent).toMatchObject([
        { op: 'startHost', targetId: 't2', version: 'v2', prompt: 'Fix the tests' },
      ])
      expect(field('Task').value).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('removes one only when asked again, and says when a workflow uses it', async () => {
    const step = { peerId: 'box', targetId: 't1', version: 'v1' }
    await draw(
      fleet([worker({ targets: [target()] })], {
        workflows: [{ id: 'w1', name: 'Before a PR', projectPath: '/w/site', steps: [step] }],
      }),
    )
    await press('Remove', row('t1'))
    expect(row('t1').textContent).toContain('Remove Unit tests from Build box? A saved workflow')
    await act(async () => void closeInnermost())
    expect(row('t1').textContent).not.toContain('from Build box?')
    expect(fake.sent).toEqual([])
    await press('Remove', row('t1'))
    await press('Remove', row('t1'))
    expect(fake.sent).toEqual([{ op: 'unconfigure', peerId: 'box', targetId: 't1', version: 'v1' }])
  })

  it('lists everything while it is offline, and lets nothing be done', async () => {
    await draw(fleet([worker({ online: false, targets: [target(), review()] })]))
    expect(text()).toContain('Build box is offline.')
    expect(text()).toContain('syntax-host is closed there')
    expect(button('New check or agent').disabled).toBe(true)
    expect(button('New check or agent').textContent).toContain('Offline')
    for (const id of ['t1', 't2']) {
      expect(button('Run', row(id)).disabled).toBe(true)
      expect(button('Remove', row(id)).disabled).toBe(true)
    }
    await press('Run Unit tests')
    expect(fake.sent).toEqual([])
  })

  it('keeps an open form when the computer goes offline, and can still close it', async () => {
    await draw(fleet([worker()]))
    await press('New check or agent')
    await type('Name', 'Tests')
    await type('Program', 'pnpm')
    await draw(fleet([worker({ online: false })]))
    expect(field('Program').value).toBe('pnpm')
    expect(submitOf(ADD).disabled).toBe(true)
    await press('New check or agent')
    await folded()
    expect(submitOf(ADD)).toBeNull()
  })

  it('says what to do for one with no project', async () => {
    await draw(fleet([worker({ host: { projects: [], providers: [] } })]))
    expect(text()).toContain('It has no project yet.')
    expect(button('New check or agent').textContent).toContain('No project there')
    expect(button('New check or agent').disabled).toBe(true)
  })
})

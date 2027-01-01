// @vitest-environment happy-dom
import type { FleetAction, FleetAnswer, FleetState } from '@harness/contracts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chosenIn, choiceIn, fieldIn, pickIn, takeIn, typeInto } from './Form.test-support'

const fake = vi.hoisted(() => ({
  fleet: null as unknown,
  sent: [] as unknown[],
  answer: {} as Record<string, unknown>,
  refuse: '',
  copied: [] as string[],
  pick: '',
  realWorkflows: false,
}))

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../system', async (original) => ({ ...(await original<object>()), WINDOWS: true }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../features/fleet/store', () => ({
  useFleet: () => fake.fleet,
  fleetAction: async (action: FleetAction): Promise<FleetAnswer> => {
    fake.sent.push(action)
    if (fake.refuse) throw new Error(fake.refuse)
    return { state: fake.fleet as FleetState, ...fake.answer }
  },
}))
vi.mock('../features/fleet/FleetWorkflows', async (original) => {
  const { FleetWorkflows } = await original<{ FleetWorkflows: () => ReactNode }>()
  return {
    FleetWorkflows: () => (fake.realWorkflows ? <FleetWorkflows /> : <p>[workflows]</p>),
  }
})
vi.mock('../features/fleet/FleetJobs', () => ({ FleetJobs: () => <p>[jobs]</p> }))
vi.mock('../clipboard', () => ({
  copyText: async (words: string) => void fake.copied.push(words),
}))
vi.mock('../ModelPicker', () => ({
  ModelPicker: ({ open, onSelect }: { open: boolean; onSelect: (id: string) => void }) =>
    open ? (
      <button type="button" onClick={() => onSelect(fake.pick)}>
        [pick]
      </button>
    ) : null,
}))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useNow: () => 600_000,
  useAgents: () => ({
    known: true,
    complete: true,
    agents: [
      {
        id: 'codex',
        name: 'Codex',
        installed: true,
        accounts: [{ id: 'default', signedIn: true, limits: [] }],
        models: [{ id: 'gpt-5.5', name: 'GPT-5.5', efforts: [], default: true }],
      },
    ],
  }),
}))

const { Devices } = await import('./Devices')
const { agentRecipe } = await import('./DevicesShare')
const { closeInnermost } = await import('./escape')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}
// The menus glide their highlight, which the test page can't.
Element.prototype.animate ??= (() => ({ cancel: () => {}, finished: Promise.resolve() })) as never

const fleet = (extra: Partial<FleetState> = {}): FleetState => ({
  name: 'Studio',
  enabled: false,
  address: '',
  port: 0,
  addresses: ['192.168.1.4', '100.80.1.2'],
  peers: [],
  projects: [{ path: '/w/site', name: 'site' }],
  shares: [],
  jobs: [],
  workflows: [],
  ...extra,
})
type Peer = FleetState['peers'][number]
type Share = FleetState['shares'][number]
const peer = (extra: Partial<Peer> = {}): Peer => ({
  id: 'laptop',
  name: 'Laptop',
  direction: 'incoming',
  online: true,
  targets: [],
  ...extra,
})
const hosting = (extra: Partial<FleetState> = {}) =>
  fleet({ enabled: true, address: '192.168.1.4', port: 4318, peers: [peer()], ...extra })

let root: Root
let el: HTMLElement
const draw = async (state: FleetState | null) => {
  fake.fleet = state
  await act(async () => root.render(<Devices key="page" {...{ at: Math.random() }} />))
}
const text = () => el.textContent ?? ''
const button = (label: string) => {
  const found = [...el.querySelectorAll('button')].filter((one) =>
    (one.getAttribute('aria-label') ?? one.textContent)?.trim().startsWith(label),
  )
  if (!found[0]) throw new Error(`No button "${label}"`)
  return found[0]
}
const press = (label: string) => act(async () => button(label).click())
const field = (label: string, within = el) => fieldIn(within, label)
const type = (label: string, value: string, within = el) => typeInto(field(label, within), value)
const pick = (label: string, option: string, within = el) => pickIn(within, label, option)
const chosen = (label: string) => chosenIn(el, label)
const choose = (kind: string) => takeIn(el, kind)
/** Until what closed has folded away (Fold.tsx), and a form is brought into view. */
const folded = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 280)))

beforeEach(() => {
  Object.assign(fake, {
    fleet: null,
    sent: [],
    answer: {},
    refuse: '',
    copied: [],
    pick: '',
    realWorkflows: false,
  })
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
  vi.useRealTimers()
})

// happy-dom lays nothing out, so this reads the rules; the rows were looked at in a real browser.
it('keeps the name of a share and how it starts beside a very long device name', async () => {
  const name = 'the-build-computer-under-the-stairs-with-a-name-nobody-ever-shortened.fritz.box'
  const laptop = peer({ id: 'laptop', name, direction: 'incoming' })
  const tests: Share = {
    id: 's1',
    name: 'Unit tests',
    peerId: 'laptop',
    projectPath: '/w/site',
    recipe: { kind: 'check', executable: 'pnpm', args: ['test'] },
    minutes: 30,
    autoApprove: true,
  }
  await draw(fleet({ peers: [laptop], shares: [tests] }))
  const state = el.querySelector('.f-dev-asks')!
  expect(state.textContent).toBe(`Starts by itself · ${name}`)
  // Its own width would push the name and the arrow out of the row.
  expect(state.hasAttribute('data-whole')).toBe(false)
  const css = readFileSync(
    path.join(import.meta.dirname, '../styles/features/device-settings.css'),
    'utf8',
  )
  const rule = css.split('.f-set__body .yl-set__state.f-dev-asks {')[1]?.split('}')[0]
  expect(Number(/min-width: (\d+)px/.exec(rule ?? '')?.[1])).toBeGreaterThan(100)
})

it('keeps “Offline” beside a very long name, and only the reason gives way', async () => {
  const away = { direction: 'outgoing' as const, online: false, error: 'connect ETIMEDOUT' }
  await draw(fleet({ peers: [peer({ ...away, name: 'the-build-computer-under-the-stairs' })] }))
  const state = el.querySelector('.yl-set__line .f-dev-state')!
  expect(state.textContent).toBe('Offline · connect ETIMEDOUT')
  expect(state.hasAttribute('data-whole')).toBe(false)
  const css = readFileSync(
    path.join(import.meta.dirname, '../styles/features/device-settings.css'),
    'utf8',
  )
  const rule = css.split('.f-set__body .yl-set__state.f-dev-state {')[1]?.split('}')[0]
  expect(Number(/min-width: (\d+)px/.exec(rule ?? '')?.[1])).toBeGreaterThan(48)
})

describe('Settings › Devices: hosting', () => {
  it('is off until its one switch is pressed, and asks for no address', async () => {
    await draw(fleet())
    const turn = el.querySelector<HTMLButtonElement>('[role="switch"]')!
    expect(turn.getAttribute('aria-checked')).toBe('false')
    expect(() => button('Make a code for another computer')).toThrow()
    expect(text()).not.toContain('Shared from this computer')
    expect(text()).not.toContain('Where it works')
    expect(text()).not.toMatch(/port|192\.168|100\.80/i)
    expect(fake.sent).toEqual([])
    await act(async () => turn.click())
    expect(fake.sent).toEqual([{ op: 'listen', address: '127.0.0.1', port: 4319, auto: true }])
  })

  it('says where it works, and the one thing to do where it doesn’t', async () => {
    await draw(hosting({ auto: true, addresses: ['192.168.1.4', '100.80.1.2'] }))
    expect(text()).toContain('They see it as Studio')
    expect(text()).toContain('If Windows asks whether Syntax may use the network, choose Allow.')
    expect([...el.querySelectorAll('.f-where-state')].map((one) => one.textContent)).toEqual([
      'Ready',
      'Ready',
    ])
    expect(text()).not.toMatch(/192\.168|100\.80|4318/)
    // 100.128 is a public address, not one of Tailscale's.
    await draw(hosting({ auto: true, addresses: ['100.128.1.2'] }))
    expect(button('Get Tailscale').textContent).toContain('sign in to the same account on both')
    await draw(hosting({ auto: true, addresses: [] }))
    expect(text()).toContain('Connect this computer to your Wi-FiNo network')
    await act(async () => el.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
    expect(fake.sent).toEqual([{ op: 'disable' }])
  })

  it('leaves one address chosen earlier as it is, and offers every network', async () => {
    await draw(hosting())
    expect(text()).toContain('Only reached at 192.168.1.4')
    expect(text()).not.toContain('Where it works')
    await press('Use every network')
    expect(fake.sent).toEqual([{ op: 'listen', address: '192.168.1.4', port: 4318, auto: true }])
    await draw(hosting({ address: '127.0.0.1' }))
    expect(text()).toContain('No other computer can use this address')
  })

  it('says why hosting or a request failed', async () => {
    await draw(hosting({ error: 'Port 4318 is in use.' }))
    expect(text()).toContain('Port 4318 is in use.')
    fake.refuse = 'No.'
    await act(async () => el.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
    expect(el.querySelector('[role="alert"]')?.textContent).toBe('No.')
  })
})

describe('Settings › Devices: the invitation', () => {
  it('shows a code to copy, keeps it nowhere, and cancels it', async () => {
    await draw(hosting())
    fake.answer = { code: 'secret-code' }
    await press('Make a code for another computer')
    fake.answer = {}
    expect(text()).toContain('secret-code')
    expect(text()).toContain('can run nothing here until you share')
    await press('Copy code')
    expect(fake.copied).toEqual(['secret-code'])
    expect(JSON.stringify({ ...localStorage })).not.toContain('secret-code')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('secret-code')
    await press('Cancel')
    expect(fake.sent).toEqual([{ op: 'invite' }, { op: 'cancelInvite' }])
    expect(text()).not.toContain('secret-code')
  })

  it('drops the code once a new device is linked', async () => {
    await draw(hosting())
    fake.answer = { code: 'secret-code' }
    await press('Make a code for another computer')
    await draw(hosting({ peers: [peer(), peer({ id: 'mini', name: 'Mini' })] }))
    expect(text()).not.toContain('secret-code')
    expect(text()).toContain('Linked with Mini')
  })

  it('drops it as well when a known device is linked again', async () => {
    const known = (linkedAt: number) => hosting({ peers: [peer({ linkedAt })] })
    await draw(known(1))
    fake.answer = { code: 'secret-code' }
    await press('Make a code for another computer')
    await draw(known(1))
    expect(text()).toContain('secret-code')
    await draw(known(2))
    expect(text()).not.toContain('secret-code')
    expect(text()).toContain(`Linked with ${peer().name}`)
  })

  it('has today’s addresses in the code it shows, as one comes and goes', async () => {
    vi.useFakeTimers()
    await draw(hosting({ auto: true, addresses: ['192.168.1.4'] }))
    fake.answer = { code: 'at-home' }
    await press('Make a code for another computer')
    await act(async () => vi.advanceTimersByTime(9 * 60_000))
    fake.answer = { code: 'and-away' }
    await draw(hosting({ auto: true, addresses: ['192.168.1.4', '100.80.1.2'] }))
    await act(async () => {})
    expect(text()).toContain('and-away')
    expect(fake.sent).toEqual([{ op: 'invite' }, { op: 'invite', again: true }])
    // It is the same code to the server, so it ends when the first one would have.
    await act(async () => vi.advanceTimersByTime(60_000))
    expect(text()).not.toContain('and-away')
    expect(text()).toContain('The code expired')
  })

  it('drops the code when it runs out', async () => {
    vi.useFakeTimers()
    await draw(hosting())
    fake.answer = { code: 'secret-code' }
    await press('Make a code for another computer')
    await act(async () => vi.advanceTimersByTime(10 * 60_000))
    expect(text()).not.toContain('secret-code')
    expect(text()).toContain('The code expired')
  })
})

describe('Settings › Devices: linked devices', () => {
  it('gives a new link no permission, and forgets one only when asked again', async () => {
    await draw(hosting())
    expect(text()).toContain('No permissions')
    expect(text()).toContain('Can run nothing here until you share')
    await press('Forget')
    expect(fake.sent).toEqual([])
    expect(text()).toContain('Forget Laptop?')
    await act(async () => void closeInnermost())
    expect(text()).not.toContain('Forget Laptop?')
    await press('Forget')
    await press('Forget')
    expect(fake.sent).toEqual([{ op: 'forget', peerId: 'laptop' }])
  })

  it('lists what a device offers, and why another can’t be reached', async () => {
    const target = {
      id: 't1',
      name: 'Unit tests',
      project: 'site',
      kind: 'check' as const,
      minutes: 10,
      autoApprove: false,
      version: 'v1',
      detail: 'pnpm test',
    }
    await draw(
      fleet({
        peers: [
          peer({ direction: 'outgoing', platform: 'darwin', targets: [target] }),
          peer({
            id: 'tower',
            name: 'Tower',
            direction: 'outgoing',
            online: false,
            lastSeen: 0,
            error: 'It refused the connection.',
          }),
        ],
      }),
    )
    expect(text()).toContain('macOS')
    expect(text()).toContain('Check in site · up to 10 min · asks there first')
    expect(text()).toContain('Offline · It refused the connection.')
    expect(text()).toContain('Seen 10m ago')
    await press('Tower')
    expect(text()).not.toContain('Offline ·')
    expect(text()).toContain('[workflows][jobs]')
  })

  it('links with a code, keeps it for another try when refused, then lets go of it', async () => {
    await draw(fleet())
    await press('Enter a code from another computer')
    await type('Code from', '  abc  ')
    const submit = () =>
      act(async () =>
        el
          .querySelector<HTMLButtonElement>(
            'form[aria-label="Enter a code from another computer"] [type="submit"]',
          )!
          .click(),
      )
    fake.refuse = 'This invite has expired.'
    await submit()
    expect(text()).toContain('This invite has expired.')
    expect(field('Code from').value).toBe('  abc  ')
    fake.refuse = ''
    await submit()
    expect(fake.sent).toEqual([
      { op: 'pair', code: 'abc' },
      { op: 'pair', code: 'abc' },
    ])
    await folded()
    expect(() => field('Code from')).toThrow()
  })

  it('starts without the code and the reason of the last time', async () => {
    await draw(fleet())
    await press('Enter a code from another computer')
    await type('Code from', 'left behind')
    fake.refuse = 'This invite has expired.'
    await act(async () => el.querySelector<HTMLElement>('form [type="submit"]')!.click())
    expect(text()).toContain('This invite has expired.')
    // Something is written in it: the first one asks, the second closes.
    await act(async () => void closeInnermost())
    expect(field('Code from').value).toBe('left behind')
    await act(async () => void closeInnermost())
    await folded()
    await press('Enter a code from another computer')
    expect(field('Code from').value).toBe('')
    expect(text()).not.toContain('This invite has expired.')
  })

  it('keeps the keyboard in the row while it asks', async () => {
    await draw(hosting())
    await press('Laptop')
    button('Forget').focus()
    await press('Forget')
    expect(document.activeElement?.textContent).toBe('Cancel')
    await press('Cancel')
    expect(document.activeElement?.textContent).toBe('Forget')
  })

  it('checks again from the heading, also before the first answer', async () => {
    vi.useFakeTimers()
    await draw(null)
    expect(text()).toContain('Looking for your computers…')
    await act(async () => vi.advanceTimersByTime(6000))
    fake.refuse = 'The server is gone.'
    await press('Try again')
    expect(fake.sent).toEqual([{ op: 'refresh' }])
    expect(text()).toContain('The server is gone.')
  })
})

describe('Settings › Devices: sharing', () => {
  const share = () =>
    act(async () => el.querySelector<HTMLButtonElement>('form [type="submit"]')!.click())
  const ready = () => !el.querySelector<HTMLButtonElement>('form [type="submit"]')!.disabled

  it('sends a program and its arguments apart, asking here first', async () => {
    await draw(hosting())
    await press('Share with it')
    expect(text()).toContain('can execute any code')
    expect(chosen('Its runs')).toBe('Ask me here first')
    await type('Name', 'Unit tests')
    await type('Command', 'pnpm test --filter "a b; rm -rf"')
    expect([...el.querySelectorAll('.f-dev-cmd code')].map((one) => one.textContent)).toEqual([
      'pnpm',
      'test',
      '--filter',
      'a b; rm -rf',
    ])
    await share()
    expect(fake.sent).toEqual([
      {
        op: 'share',
        share: {
          name: 'Unit tests',
          peerId: 'laptop',
          projectPath: '/w/site',
          recipe: { kind: 'check', executable: 'pnpm', args: ['test', '--filter', 'a b; rm -rf'] },
          minutes: 30,
          autoApprove: false,
        },
      },
    ])
    await folded()
    expect(el.querySelector('form[aria-label="Share a check or an agent"]')).toBeNull()
  })

  it('brings the form into view, which is asked for from a row further up', async () => {
    const seen = vi.fn()
    HTMLElement.prototype.scrollIntoView = seen
    await draw(hosting())
    await press('Share with it')
    await folded()
    expect(
      seen.mock.instances.map((one) => (one as HTMLElement).getAttribute('aria-label')),
    ).toContain('Share a check or an agent')
  })

  it('never guesses the device or the project when there are more', async () => {
    await draw(
      hosting({
        peers: [peer(), peer({ id: 'mini', name: 'Mini' })],
        projects: [
          { path: '/w/site', name: 'site' },
          { path: '/w/api', name: 'api' },
        ],
      }),
    )
    await press('Share a check')
    await type('Name', 'Tests')
    await type('Command', 'pnpm')
    expect(chosen('Computer')).toBe('Choose a computer')
    expect(chosen('Project')).toBe('Choose a project')
    expect(ready()).toBe(false)
    await pick('Computer', 'Mini')
    expect(ready()).toBe(false)
    await pick('Project', 'api')
    expect(ready()).toBe(true)
  })

  it('asks for a device again when the chosen one was forgotten meanwhile', async () => {
    const mini = peer({ id: 'mini', name: 'Mini' })
    await draw(hosting({ peers: [peer(), mini] }))
    await press('Share a check')
    await pick('Computer', 'Laptop')
    await type('Name', 'Tests')
    await type('Command', 'pnpm')
    expect(ready()).toBe(true)
    await draw(hosting({ peers: [mini] }))
    expect(chosen('Computer')).toBe('Choose a computer')
    expect(ready()).toBe(false)
  })

  it('warns about starting without asking, and turns it off for another recipe', async () => {
    await draw(hosting())
    await press('Share a check')
    expect(chosen('Its runs')).toBe('Ask me here first')
    await pick('Its runs', 'Start by themselves')
    expect(text()).toContain('Laptop can then run this at any time')
    await choose('Agent')
    expect(chosen('Its runs')).toBe('Ask me here first')
  })

  it('shares an agent on this computer’s own sign-in, or an API connection', async () => {
    await draw(hosting())
    await press('Share a check')
    await choose('Agent')
    await type('Name', 'Review')
    expect(text()).toContain('GPT-5.5 · Codex')
    expect(text()).toContain('They stay here.')
    fake.pick = 'api:conn1:anthropic%2Fopus'
    await press('Model: GPT-5.5')
    await press('[pick]')
    await share()
    expect(fake.sent).toMatchObject([
      {
        share: {
          recipe: {
            kind: 'agent',
            provider: 'api',
            connectionId: 'conn1',
            model: 'anthropic/opus',
          },
        },
      },
    ])
  })

  it('shows what is shared with whom, and stops it', async () => {
    await draw(
      hosting({
        shares: [
          {
            id: 's1',
            name: 'Unit tests',
            peerId: 'laptop',
            projectPath: '/w/site',
            recipe: { kind: 'check', executable: 'pnpm', args: ['test'] },
            minutes: 10,
            autoApprove: true,
          },
        ],
      }),
    )
    expect(text()).toContain('Starts by itself · Laptop')
    expect(text()).toContain('For Laptop, in site, up to 10 min a run.')
    expect(text()).toContain('Can run here: Unit tests.')
    await press('Stop sharing')
    expect(fake.sent).toEqual([{ op: 'unshare', id: 's1' }])
  })
})

describe('Settings › Devices: on this computer alone', () => {
  const localShare = (extra: Partial<Share> = {}): Share => ({
    id: 'here1',
    name: 'Lint',
    peerId: 'local',
    projectPath: '/w/site',
    recipe: { kind: 'check', executable: 'pnpm', args: ['lint'] },
    minutes: 10,
    autoApprove: true,
    ...extra,
  })
  const target = (extra: Partial<Peer['targets'][number]> = {}) => ({
    id: 'here1',
    name: 'Lint',
    project: 'site',
    kind: 'check' as const,
    minutes: 10,
    autoApprove: true,
    version: 'v1',
    detail: 'pnpm',
    ...extra,
  })
  /** As the server lists this computer once it has something to run. */
  const thisComputer = () =>
    peer({
      id: 'local',
      name: 'This computer',
      direction: 'outgoing',
      platform: 'darwin',
      targets: [target()],
    })
  const form = () => el.querySelector<HTMLFormElement>('form[aria-label="Add a check or an agent"]')
  const submit = () => form()!.querySelector<HTMLButtonElement>('[type="submit"]')!

  it('adds a check with hosting off and nothing linked, and speaks of no sharing', async () => {
    await draw(fleet())
    await press('Add a check or an agent')
    expect(form()!.textContent).not.toMatch(/shar/i)
    expect(() => choiceIn(el, 'Its runs')).toThrow()
    expect(() => choiceIn(el, 'Computer')).toThrow()
    expect(submit().textContent).toBe('Add')
    expect(submit().disabled).toBe(true)
    await type('Name', 'Lint')
    await type('Command', 'pnpm lint')
    await act(async () => submit().click())
    expect(fake.sent).toEqual([
      {
        op: 'share',
        share: {
          name: 'Lint',
          peerId: 'local',
          projectPath: '/w/site',
          recipe: { kind: 'check', executable: 'pnpm', args: ['lint'] },
          minutes: 30,
          autoApprove: true,
        },
      },
    ])
    await folded()
    expect(form()).toBeNull()
  })

  it('adds an agent the same way, and keeps the form when it is refused', async () => {
    await draw(fleet())
    await press('Add a check or an agent')
    await choose('Agent')
    await type('Name', 'Review')
    fake.refuse = 'Remove an unused shared action first.'
    await act(async () => submit().click())
    expect(form()!.textContent).toContain('Remove an unused shared action first.')
    expect(field('Name').value).toBe('Review')
    expect(fake.sent).toMatchObject([
      {
        share: { peerId: 'local', recipe: { kind: 'agent', provider: 'codex', model: 'gpt-5.5' } },
      },
    ])
  })

  it('has no device to forget or share with, and is no device to use or link', async () => {
    await draw(fleet({ shares: [localShare()], peers: [thisComputer()] }))
    expect(button('Lint').textContent).toContain('Check')
    expect(text()).toContain('In site, up to 10 min a run.')
    expect(() => button('Forget')).toThrow()
    expect(() => button('Share')).toThrow()
    expect(() => button('Stop sharing')).toThrow()
    expect(() => button('This computer')).toThrow()
    expect(button('Enter a code from another computer').textContent).toContain('None yet')
    expect(text()).not.toContain('Linked to this computer')
    expect(text()).not.toContain('Shared from this computer')
    expect(text()).not.toContain('Not linked')
  })

  it('stays out of what is shared with a linked device, which still asks here first', async () => {
    await draw(
      hosting({
        shares: [localShare(), localShare({ id: 's1', name: 'Unit tests', peerId: 'laptop' })],
        peers: [peer(), thisComputer()],
      }),
    )
    expect(text()).toContain('Can run here: Unit tests.')
    expect(
      [...el.querySelectorAll('button')].filter((one) => one.textContent === 'Forget'),
    ).toHaveLength(1)
    await draw(hosting({ shares: [localShare()], peers: [peer(), thisComputer()] }))
    expect(text()).toContain('No permissions')
    expect(button('Share a check').textContent).toContain('Nothing shared')
    await press('Share a check')
    await act(async () => choiceIn(el, 'Computer').click())
    expect([...el.querySelectorAll('[role="option"]')].map((one) => one.textContent)).toEqual([
      'Laptop',
    ])
    expect(chosen('Its runs')).toBe('Ask me here first')
  })

  it('removes one only when asked again, and says when a workflow uses it', async () => {
    const step = { peerId: 'local', targetId: 'here1', version: 'v1' }
    await draw(
      fleet({
        shares: [localShare()],
        peers: [thisComputer()],
        workflows: [{ id: 'w1', name: 'Before a PR', projectPath: '/w/site', steps: [step] }],
      }),
    )
    await press('Remove')
    expect(text()).toContain('Remove Lint? A saved workflow uses it')
    await act(async () => void closeInnermost())
    expect(text()).not.toContain('Remove Lint?')
    expect(fake.sent).toEqual([])
    await press('Remove')
    await press('Remove')
    expect(fake.sent).toEqual([{ op: 'unshare', id: 'here1' }])
  })

  it('says when its project is closed, as no workflow can use it then', async () => {
    await draw(fleet({ shares: [localShare()], projects: [] }))
    expect(text()).toContain('site isn’t open here')
    expect(text()).toContain('until that project is open here again')
  })

  it('goes into one workflow with another device', async () => {
    fake.realWorkflows = true
    const mini = peer({
      id: 'mini',
      name: 'Mini',
      direction: 'outgoing',
      targets: [target({ id: 't9', name: 'Windows tests', autoApprove: false, version: 'v9' })],
    })
    await draw(fleet({ shares: [localShare()], peers: [thisComputer(), mini] }))
    await press('New workflow')
    await type('Name', 'Everywhere')
    await press('Add a step')
    const second = el.querySelector<HTMLElement>('[role="group"][aria-label="Step 2"]')!
    await pick('Runs', 'Windows tests', second)
    // Only the other device has somebody of its own to ask.
    expect(text()).toContain('Mini approves each run')
    expect(text()).not.toContain('This computer approves each run')
    await act(async () =>
      el
        .querySelector<HTMLButtonElement>('form[aria-label="New workflow"] [type="submit"]')!
        .click(),
    )
    expect(fake.sent).toEqual([
      {
        op: 'save',
        plan: {
          name: 'Everywhere',
          projectPath: '/w/site',
          steps: [
            { peerId: 'local', targetId: 'here1', version: 'v1' },
            { peerId: 'mini', targetId: 't9', version: 'v9' },
          ],
        },
      },
    ])
  })
})

describe('recipes', () => {
  it('takes a picker’s key apart', () => {
    expect(agentRecipe('acp:kimi:automatic')).toEqual({
      kind: 'agent',
      provider: 'acp',
      agent: 'kimi',
    })
    expect(agentRecipe('')).toBeNull()
  })
})

// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { FleetAction, FleetJob, FleetState, FleetWorkflow } from '@harness/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  state: null as unknown,
  act: vi.fn<(action: { op: string }) => Promise<unknown>>(),
}))
vi.mock('./store', () => ({ useFleet: () => store.state, fleetAction: store.act }))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))

const { FleetJobs, lastTimeOf, patchBytes, patchLines, plainOutput, runsOf } =
  await import('./FleetJobs')

const job = (id: string, more: Partial<FleetJob> = {}): FleetJob => ({
  id,
  runId: 'r1',
  name: `Step ${id}`,
  peerId: 'p1',
  peerName: 'Mac mini',
  projectPath: '/w/app',
  targetId: `t-${id}`,
  kind: 'check',
  detail: 'pnpm test',
  direction: 'outgoing',
  state: 'passed',
  base: 'a1b2c3d4e5f6',
  snapshotId: 's1',
  files: [],
  bytes: 0,
  createdAt: 1000,
  updatedAt: 13_000,
  output: '',
  step: 0,
  ...more,
})
const fleet = (jobs: FleetJob[]): FleetState => ({
  name: 'This Mac',
  enabled: true,
  address: '',
  port: 0,
  addresses: [],
  peers: [],
  projects: [],
  shares: [],
  jobs,
  workflows: [],
})

let root: Root
let page: HTMLElement
async function draw(jobs: FleetJob[] | null, props: Parameters<typeof FleetJobs>[0] = {}) {
  store.state = jobs && fleet(jobs)
  await act(async () => root.render(<FleetJobs {...props} />))
}
const button = (words: string, within: Element = page) =>
  [...within.querySelectorAll('button')].find((one) => one.textContent?.startsWith(words))
const press = (el: Element | undefined | null) =>
  act(async () => (el as HTMLElement | null | undefined)?.click())
const actions = () => store.act.mock.calls.map(([action]) => action as FleetAction)
const runs = () => [...page.querySelectorAll<HTMLElement>('[data-run]')]
const openRun = (at = 0) => press(runs()[at]?.querySelector('[aria-expanded]'))
const openStep = (id: string) => press(page.querySelector(`[data-step="${id}"] > [aria-expanded]`))

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  store.act.mockReset().mockResolvedValue({})
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

describe('the runs', () => {
  it('say that nothing has run only where there is something to run', async () => {
    await draw([])
    expect(page.textContent).toBe('')
    const mac = { id: 'p1', name: 'Mac mini', online: true, targets: [] }
    const alone = fleet([])
    const drawn = async (state: FleetState) => {
      store.state = state
      await act(async () => root.render(<FleetJobs key={Math.random()} />))
      return page.textContent
    }
    expect(await drawn({ ...alone, peers: [{ ...mac, direction: 'incoming' }] })).toBe('')
    // The row that adds a workflow says already that there is none.
    expect(await drawn({ ...alone, peers: [{ ...mac, direction: 'outgoing' }] })).toBe('')
    const workflow = { id: 'w1', name: 'Nightly', steps: [] } as unknown as FleetWorkflow
    expect(await drawn({ ...alone, workflows: [workflow] })).toBe('Nothing has run yet.')
  })

  it('are one group each, newest first, their steps in order', () => {
    const list = runsOf([
      job('b', { step: 1 }),
      job('a', { step: 0, state: 'running' }),
      job('c', { runId: 'r2', createdAt: 2000 }),
      job('d', { direction: 'incoming' }),
    ])
    expect(list.map((run) => run.jobs.map((one) => one.id))).toEqual([['c'], ['a', 'b'], ['d']])
    expect(list[1]).toMatchObject({ title: 'Step a and 1 more', state: 'running' })
  })

  it('fold their steps, which say what they were given and what came back', async () => {
    await draw([
      job('a', {
        state: 'failed',
        files: ['src/a.ts', 'src/b.ts'],
        bytes: 2048,
        prompt: 'Look at the login',
        startedAt: 1000,
        exitCode: 2,
        error: 'It broke',
        detail: 'Unit tests · pnpm test',
        output: '<b>one</b>\n\u001b[31mtwo\u001b[0m',
      }),
      job('b', { step: 1, state: 'cancelled' }),
      job('z', { runId: 'r0', targetId: 't-a', createdAt: 10, startedAt: 10, updatedAt: 5010 }),
    ])
    expect(page.querySelector('[data-job]')).toBeNull()
    await openRun()
    expect(page.querySelector('.yl-tl__says')?.textContent).toBe('It broke')
    expect(page.querySelector('[data-step="a"] .yl-tl__title')?.textContent).toBe('Unit tests')
    await openStep('a')
    const step = page.querySelector('[data-job="a"]')!
    for (const words of [
      'pnpm test',
      'Look at the login',
      'a1b2c3d4 with 2 selected edits (2 KB)',
      'Exit code 2 · 12s',
      'Passed · 5s',
      'It broke',
    ])
      expect(step.textContent).toContain(words)
    // A log is text, whatever is in it.
    expect(step.querySelector('b')).toBeNull()
    expect(step.querySelector('pre')?.textContent).toBe('<b>one</b>\ntwo')
    await press(button('Show files', step))
    expect([...step.querySelectorAll('li')].map((one) => one.textContent)).toEqual([
      'src/a.ts',
      'src/b.ts',
    ])
  })

  it('are stopped while they are on, and tried again under a new id when they did not pass', async () => {
    await draw([job('a', { state: 'running', startedAt: 1000 }), job('b', { state: 'queued' })])
    expect(button('Retry')).toBeUndefined()
    await press(button('Stop'))
    await draw([job('a', { state: 'failed' }), job('b', { state: 'cancelled' })])
    expect(button('Stop')).toBeUndefined()
    await press(button('Retry'))
    await press(button('Retry'))
    const [stop, first, second] = actions()
    expect(stop).toEqual({ op: 'stop', runId: 'r1' })
    expect(first).toMatchObject({ op: 'retry', runId: 'r1' })
    expect((first as { requestId: string }).requestId).not.toBe(
      (second as { requestId: string }).requestId,
    )
  })

  it('run again as they were once all passed, and not while an end is unknown', async () => {
    await draw([job('a')])
    expect(button('Retry')).toBeUndefined()
    await openRun()
    await press(button('Run again'))
    expect(actions()).toMatchObject([{ op: 'retry', runId: 'r1' }])
    await draw([job('a', { state: 'unknown' })])
    expect(button('Retry')).toBeUndefined()
    expect(button('Run again')).toBeUndefined()
  })

  it('saves a successful outgoing run as a workflow without running it again', async () => {
    await draw([job('a')])
    await openRun()
    await press(button('Save as workflow'))
    expect(actions()).toEqual([{ op: 'saveRun', runId: 'r1' }])
    expect(button('Saved in Devices')).toBeDefined()
  })

  it('that were retried stand where they were retried, with the steps they took along', () => {
    const list = runsOf([
      job('a', { runId: 'r2', createdAt: 1 }),
      job('b', { runId: 'r2', createdAt: 90, step: 1 }),
      job('c', { runId: 'r1', createdAt: 50 }),
    ])
    expect(list.map((run) => run.id)).toEqual(['r2', 'r1'])
  })

  it('send one press once, and say what went wrong', async () => {
    let fail = (_: Error) => {}
    store.act.mockReturnValueOnce(new Promise((_, no) => (fail = no)))
    await draw([job('a', { state: 'running' })])
    await press(button('Stop'))
    await press(button('Stop'))
    expect(actions()).toHaveLength(1)
    await act(async () => fail(new Error('Not connected')))
    expect(page.querySelector('[role="alert"]')?.textContent).toBe('Not connected')
    expect(button('Stop')?.disabled).toBe(false)
  })

  it('are checked against the files as they are now', async () => {
    await draw([job('a')])
    await openRun()
    await press(button('Check for changes'))
    expect(actions()).toEqual([{ op: 'verify', runId: 'r1' }])
    expect(page.textContent).toContain('The files are as they were when this ran.')
    await draw([job('a', { stale: true })])
    expect(page.textContent).toContain('Files changed since')
  })

  it('finds the step’s run before this one, not one that is still on', () => {
    const now = job('a', { createdAt: 9 })
    const before = job('b', { runId: 'r0', targetId: 't-a', createdAt: 5 })
    const on = { ...before, id: 'c', runId: 'r3', createdAt: 7, state: 'running' as const }
    expect(lastTimeOf(now, [now, before, on])).toBe(before)
    expect(lastTimeOf(before, [now, before, on])).toBeUndefined()
  })
})

describe('an ask', () => {
  it('says that this repository’s scripts run here and what the other device gets', async () => {
    await draw(
      [
        job('a', { direction: 'incoming', state: 'approval' }),
        job('b', { direction: 'incoming', state: 'approval', kind: 'agent', createdAt: 2000 }),
        job('c', { direction: 'incoming', state: 'running' }),
      ],
      { approvalsOnly: true },
    )
    const cards = [...page.querySelectorAll<HTMLElement>('[data-job]')]
    expect(cards.map((one) => one.dataset['job'])).toEqual(['a', 'b'])
    expect(cards[0]!.textContent).toContain(
      'The scripts of this repository run on this computer (This Mac), as you. Mac mini gets the output and the result.',
    )
    expect(cards[0]!.textContent).not.toContain('patch')
    expect(cards[1]!.textContent).toContain('and the patch the agent makes')
    await press(button('Allow', cards[0]))
    await press(button('Deny', cards[1]))
    expect(actions()).toEqual([
      { op: 'decide', id: 'a', allow: true },
      { op: 'decide', id: 'b', allow: false },
    ])
  })

  it('of your own says what is sent', async () => {
    await draw([job('a', { state: 'approval', files: ['x'], bytes: 5 })], { approvalsOnly: true })
    expect(page.textContent).toContain(
      'Mac mini gets version a1b2c3d4 with 1 selected edit (5 bytes)',
    )
  })

  it('that runs here shows the whole command shared here, which the other device never sent', async () => {
    const ask = job('a', { direction: 'incoming', state: 'approval', detail: 'Tests · pnpm' })
    store.state = {
      ...fleet([ask]),
      shares: [
        {
          id: 't-a',
          name: 'Tests',
          projectPath: '/w/app',
          peerId: 'p1',
          recipe: { kind: 'check', executable: 'pnpm', args: ['test', '-t', 'a b'] },
          minutes: 5,
          autoApprove: false,
        },
      ],
    } satisfies FleetState
    await act(async () => root.render(<FleetJobs approvalsOnly />))
    expect(page.textContent).toContain('Commandpnpm test -t "a b"')
    await draw([{ ...ask, direction: 'outgoing' }], { approvalsOnly: true })
    expect(page.textContent).toContain('Programpnpm')
  })

  it('of your own that runs on this computer says so', async () => {
    const mine = job('a', { state: 'approval', peerId: 'local', peerName: 'This computer' })
    await draw([mine], { approvalsOnly: true })
    expect(page.textContent).toContain(
      'The scripts of this repository run on this computer (This Mac), as you.',
    )
    expect(page.textContent).not.toContain('Send this')
  })

  it('that waits for the other device is not yours to answer', async () => {
    await draw([job('a', { state: 'waiting' })], { approvalsOnly: true })
    expect(page.innerHTML).toBe('')
    await draw([job('a', { state: 'waiting' })])
    await openRun()
    expect(page.textContent).toContain('Waiting for approval there')
    expect(button('Allow')).toBeUndefined()
  })

  it('takes no click that lands as it comes up', async () => {
    await draw([job('a', { state: 'approval' })], { approvalsOnly: true })
    await act(async () => {
      button('Allow')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    expect(actions()).toEqual([])
  })
})

describe('in a chat', () => {
  it('shows only its own runs: those still on and the last that ended, until put away', async () => {
    const mine = { threadId: 'c1' }
    const jobs = [
      job('old', { ...mine, runId: 'r0', createdAt: 1 }),
      job('on', { ...mine, runId: 'r1', createdAt: 2, state: 'running' }),
      job('new', { ...mine, runId: 'r2', createdAt: 3 }),
      job('other', { threadId: 'c2', runId: 'r3', createdAt: 4 }),
      job('in', { ...mine, runId: 'r4', direction: 'incoming', createdAt: 5 }),
    ]
    await draw(jobs, mine)
    expect(runs().map((one) => one.dataset['run'])).toEqual(['r2', 'r1'])
    expect(page.querySelector('[data-job]')).toBeNull()
    await press(page.querySelector('[aria-label="Hide Step new"]'))
    expect(runs().map((one) => one.dataset['run'])).toEqual(['r1'])
    await draw(jobs, { threadId: 'c9' })
    expect(page.innerHTML).toBe('')
    await draw(null, mine)
    expect(page.innerHTML).toBe('')
  })

  it('opens a run that needs you', async () => {
    await draw([job('a', { threadId: 'c1', state: 'approval' })], { threadId: 'c1' })
    expect(button('Allow')).toBeDefined()
  })
})

describe('a patch', () => {
  const text = [
    'diff --git a/x.ts b/x.ts',
    'index 1..2 100644',
    '--- a/x.ts',
    '+++ b/x.ts',
    '@@ -1,2 +1,2 @@',
    ' same',
    '--- gone',
    '+++ came',
    'diff --git a/p.png b/p.png',
    'GIT binary patch',
    'literal 3',
    '+abc',
    '',
  ].join('\n')

  it('is read when asked for, once, and saved byte for byte', async () => {
    const bytes = new TextEncoder().encode(`${text}é`)
    const patch = btoa(String.fromCharCode(...bytes))
    expect(patchBytes(patch)).toEqual(bytes)
    store.act.mockResolvedValue({ patch })
    const saved: Blob[] = []
    const made = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      saved.push(blob as Blob)
      return 'blob:x'
    })
    const names: string[] = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download)
    })
    await draw([job('a', { hasPatch: true, kind: 'agent', name: 'Fix / it' })])
    await openRun()
    expect(actions()).toEqual([])
    await press(button('Show patch'))
    expect(page.querySelector('[data-kind="add"]')?.textContent).toContain('++ came')
    await press(button('Save patch'))
    expect(actions()).toEqual([{ op: 'patch', id: 'a' }])
    expect(names).toEqual(['Fix-it-a1b2c3d4.patch'])
    expect(new Uint8Array(await saved[0]!.arrayBuffer())).toEqual(bytes)
    made.mockRestore()
    click.mockRestore()
  })

  it('is drawn by its hunks, with nothing of what is binary', () => {
    expect(patchLines(text)).toEqual([
      { kind: 'hunk', text: 'a/x.ts b/x.ts' },
      { kind: 'note', text: '@@ -1,2 +1,2 @@' },
      { text: 'same' },
      { kind: 'del', text: '-- gone' },
      { kind: 'add', text: '++ came' },
      { kind: 'hunk', text: 'a/p.png b/p.png' },
      { kind: 'note', text: 'Binary file, in the saved patch' },
    ])
  })
})

it('reads output as a terminal leaves it', () => {
  expect(plainOutput('\u001b]0;title\u0007a\r\n10%\r50%\r100%\r\n\u001b[1;32mok\u001b[0m')).toBe(
    'a\n100%\nok',
  )
})

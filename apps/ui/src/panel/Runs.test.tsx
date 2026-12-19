// @vitest-environment happy-dom
import type { ParallelGroup, ParallelRun } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const listed = vi.hoisted(() => ({
  groups: [] as ParallelGroup[],
  stopped: [] as string[],
  kept: [] as Array<[string, string]>,
  tabs: [] as string[],
}))

vi.mock('../features/parallel/parallel', () => ({ useParallelEnabled: () => true }))
// The running mark draws in a worker, which the test page has not.
vi.mock('../icons', async (original) => ({
  ...(await original<typeof import('../icons')>()),
  RunningIcon: () => null,
}))
vi.mock('../features/parallel/store', async (original) => ({
  ...(await original<typeof import('../features/parallel/store')>()),
  useRunGroups: () => ({ cwd: 'E:/shop', groups: listed.groups }),
  stopGroup: async (group: string) => {
    listed.stopped.push(group)
    return undefined
  },
  keepRun: async (group: string, chat: string) => {
    listed.kept.push([group, chat])
    return undefined
  },
}))
vi.mock('../tabAsk', () => ({
  askTab: (ask: { page: string }) => {
    listed.tabs.push(ask.page)
    return true
  },
}))

const { RunsPane, canKeep, changeWords } = await import('./Runs')

const run = (number: number, over: Partial<ParallelRun> = {}): ParallelRun => ({
  number,
  chat: `th-${number}`,
  provider: 'codex',
  model: 'gpt-5.5',
  state: 'done',
  checkoutRemoved: false,
  result: { commits: 0, files: ['cart.ts'], fileCount: 1, uncommitted: true },
  ...over,
})

const group = (runs: ParallelRun[], over: Partial<ParallelGroup> = {}): ParallelGroup => ({
  id: 'g1',
  cwd: 'E:/shop',
  prompt: 'Keep the cart when a signed-out person checks out.',
  created: 1,
  runs,
  ...over,
})

let root: Root
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  listed.stopped = []
  listed.kept = []
  listed.tabs = []
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const buttons = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].filter(
    (button) => button.textContent === name,
  )

describe('the Runs pane', () => {
  it('says what each run changed and when one can be kept', () => {
    expect(changeWords(run(1))).toBe('1 file')
    expect(
      changeWords(run(1, { result: { commits: 2, files: [], fileCount: 3, uncommitted: false } })),
    ).toBe('3 files, 2 commits')
    expect(
      changeWords(run(1, { result: { commits: 0, files: [], fileCount: 0, uncommitted: false } })),
    ).toBe('No changes')
    expect(canKeep(group([run(1), run(2)]), run(1))).toBe(true)
    // Not while another still works, not twice, not without changes.
    expect(canKeep(group([run(1), run(2, { state: 'working' })]), run(1))).toBe(false)
    expect(canKeep(group([run(1)], { kept: 'th-1' }), run(1))).toBe(false)
    const empty = run(1, { result: { commits: 0, files: [], fileCount: 0, uncommitted: false } })
    expect(canKeep(group([empty]), empty)).toBe(false)
  })

  it('shows three runs, one failing with its reason, and stops the ones still working', async () => {
    listed.groups = [
      group([
        run(1, { state: 'working' }),
        run(2, { state: 'failed', error: 'Your Codex account reached its usage limit.' }),
        run(3, { state: 'needs_you' }),
      ]),
    ]
    await act(async () => root.render(<RunsPane active />))
    const metas = [...host.querySelectorAll('.yl-task__from')].map((one) => one.textContent)
    expect(metas).toEqual([
      'Working',
      'Failed · Your Codex account reached its usage limit.',
      'Needs you',
    ])
    expect(host.querySelector('.yl-pane__detail')?.textContent).toBe('2 working')
    expect(buttons('Keep')).toHaveLength(0)
    await act(async () => buttons('Stop all')[0]!.click())
    expect(listed.stopped).toEqual(['g1'])
  })

  it('opens a run in a tab and keeps one only on the second click', async () => {
    listed.groups = [group([run(1, { state: 'stopped' }), run(2), run(3, { state: 'failed' })])]
    await act(async () => root.render(<RunsPane active />))
    expect(buttons('Stop all')).toHaveLength(0)
    await act(async () => buttons('Open')[1]!.click())
    expect(listed.tabs).toEqual(['chat:th-2'])
    expect(buttons('Keep')).toHaveLength(3)
    await act(async () => buttons('Keep')[1]!.click())
    expect(listed.kept).toEqual([])
    await act(async () => buttons('Keep this one?')[0]!.click())
    expect(listed.kept).toEqual([['g1', 'th-2']])
  })

  it('says which run was kept and offers no more keeping', async () => {
    listed.groups = [
      group(
        [run(1, { checkoutRemoved: true }), run(2, { state: 'stopped', checkoutRemoved: true })],
        { kept: 'th-1' },
      ),
    ]
    await act(async () => root.render(<RunsPane active />))
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'Kept run 1. Its changes are in this chat’s folder.',
    )
    expect(buttons('Keep')).toHaveLength(0)
    expect(host.querySelector('.yl-task__from')?.textContent).toBe('Kept')
    // Its changes went to the chat's folder: the kept row counts none.
    expect(host.querySelector('.yl-prun')?.querySelector('.yl-task__when')).toBeNull()
  })
})

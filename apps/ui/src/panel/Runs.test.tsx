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
  kept: [] as Array<[string, string, unknown?]>,
  tabs: [] as string[],
  /** Chats the chat list does not have any more. */
  gone: [] as string[],
  unread: false,
  /** Ends the Keep that was asked for, with its error if it failed. */
  keepEnds: undefined as ((error?: string) => void) | undefined,
  slowKeep: false,
}))

vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useSummary: (id: string | null) => (id && !listed.gone.includes(id) ? { id } : null),
}))

vi.mock('../features/parallel/parallel', () => ({ useParallelEnabled: () => true }))
// The running mark draws in a worker, which the test page has not.
vi.mock('../icons', async (original) => ({
  ...(await original<typeof import('../icons')>()),
  RunningIcon: () => null,
}))
vi.mock('../features/parallel/store', async (original) => ({
  ...(await original<typeof import('../features/parallel/store')>()),
  useRunGroups: () => ({
    cwd: 'E:/shop',
    groups: listed.groups,
    ...(listed.unread ? { unread: true } : {}),
  }),
  stopGroup: async (group: string) => {
    listed.stopped.push(group)
    return undefined
  },
  keepRun: async (group: string, chat: string, into?: unknown) => {
    listed.kept.push(into ? [group, chat, into] : [group, chat])
    if (!listed.slowKeep) return undefined
    return new Promise<string | undefined>((resolve) => (listed.keepEnds = resolve))
  },
}))
vi.mock('../tabAsk', () => ({
  askTab: (ask: { page: string }) => {
    listed.tabs.push(ask.page)
    return true
  },
}))

const { RunsPane, canKeep, changeWords, keepQuestion } = await import('./Runs')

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
  listed.gone = []
  listed.unread = false
  listed.slowKeep = false
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const buttons = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].filter(
    (button) => button.textContent === name,
  )

/** The yes to the question Keep asks under its run. */
/** The question's yes; one that is folding away no longer counts. */
const confirm = () =>
  [...host.querySelectorAll<HTMLButtonElement>('.yl-prun__ask [data-ink]')].find(
    (button) => !button.closest('[inert]'),
  )!

/** The notes on screen, without one whose room is closing (Fold.tsx). */
const said = () =>
  [...host.querySelectorAll('.yl-runs__said')]
    .filter((one) => !one.closest('[inert]'))
    .map((one) => one.textContent)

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
    // While another still works (Keep stops it first), but not while this one works,
    // not during another Keep, not twice, not without changes.
    expect(canKeep(group([run(1), run(2, { state: 'working' })]), run(1))).toBe(true)
    const working = run(1, { state: 'working' })
    expect(canKeep(group([working]), working)).toBe(false)
    expect(canKeep(group([run(1), run(2)], { keeping: true }), run(1))).toBe(false)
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
    // Only the run that is not working itself can be kept; Keep stops the others.
    expect(buttons('Keep')).toHaveLength(1)
    await act(async () => buttons('Stop all')[0]!.click())
    expect(listed.stopped).toEqual(['g1'])
  })

  it('has the runs at work on top, then the newest, each with its time', async () => {
    const today = new Date()
    const at = (hour: number) => today.setHours(hour, 5, 0, 0)
    listed.groups = [
      group([run(1)], { id: 'g3', prompt: 'Newest', created: at(3) }),
      group([run(2)], { id: 'g2', prompt: 'Older', created: at(1) }),
      group([run(3, { state: 'working' })], { id: 'g1', prompt: 'At work', created: at(0) }),
    ]
    await act(async () => root.render(<RunsPane active />))
    const all = (name: string) =>
      [...host.querySelectorAll(`.yl-runs__${name}`)].map((one) => one.textContent)
    expect(all('prompt')).toEqual(['At work', 'Newest', 'Older'])
    expect(all('when')[1]).toMatch(/^0?3:05/)
  })

  it('lets the head close its room as the last run ends, instead of the list jumping up', async () => {
    listed.groups = [group([run(1, { state: 'working' })])]
    await act(async () => root.render(<RunsPane active />))
    listed.groups = [group([run(1)])]
    await act(async () => root.render(<RunsPane active close={() => {}} />))
    expect(host.querySelector('.yl-pane__head')?.closest('[inert]')).not.toBeNull()
  })

  it('offers Open only for a run whose chat is still there', async () => {
    listed.groups = [group([run(1), run(2, { checkoutRemoved: true })], { kept: 'th-1' })]
    listed.gone = ['th-2']
    await act(async () => root.render(<RunsPane active />))
    expect(buttons('Open').map((button) => button.getAttribute('aria-label'))).toEqual([
      'Open Run 1',
    ])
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
    // Cancel takes the question back.
    await act(async () => buttons('Cancel')[0]!.click())
    expect(confirm()).toBeUndefined()
    await act(async () => buttons('Keep')[1]!.click())
    expect(confirm().textContent).toBe('Keep run 2')
    await act(async () => confirm().click())
    expect(listed.kept).toEqual([['g1', 'th-2']])
  })

  it('says it is keeping a run from the click on, and no old error beside the success', async () => {
    listed.slowKeep = true
    listed.groups = [group([run(1), run(2)])]
    await act(async () => root.render(<RunsPane active />))
    await act(async () => buttons('Keep')[0]!.click())
    await act(async () => confirm().click())
    expect(said()).toEqual(['Keeping…'])
    // The connection went while the server went on: the groups read since say it was kept.
    await act(async () => listed.keepEnds!('Connection to the server was lost.'))
    expect(said()).toEqual(['Connection to the server was lost.'])
    listed.groups = [group([run(1), run(2)], { keeping: true })]
    await act(async () => root.render(<RunsPane active />))
    expect(said()).toEqual(['Keeping…'])
    listed.groups = [group([run(1), run(2)], { kept: 'th-1' })]
    await act(async () => root.render(<RunsPane active />))
    expect(said()).toEqual(['Kept run 1.'])
  })

  it('drops the error of a lost Keep once the server says it was cut off', async () => {
    listed.slowKeep = true
    const earlier = 'Taste Code closed during Keep. The folder was put back as it was.'
    const now = 'Taste Code closed during Keep, before the folder was changed; nothing was kept.'
    const show = async (over: Partial<ParallelGroup>) => {
      listed.groups = [group([run(1), run(2)], over)]
      await act(async () => root.render(<RunsPane active />))
    }
    const keepFails = async (error: string) => {
      await act(async () => buttons('Keep')[0]!.click())
      await act(async () => confirm().click())
      await act(async () => listed.keepEnds!(error))
    }
    // The note of an earlier Keep says nothing of why this one was refused.
    await show({ keepNote: earlier })
    await keepFails('The folder changed meanwhile.')
    expect(said()).toEqual([earlier, 'The folder changed meanwhile.'])
    await keepFails('Connection to the server was lost.')
    expect(said()).toEqual([earlier, 'Connection to the server was lost.'])
    await show({})
    expect(said()).toEqual(['Connection to the server was lost.'])
    await show({ keepNote: now })
    expect(said()).toEqual([now])
    // The next one is refused beside the note that is there by now.
    await keepFails('The folder changed meanwhile.')
    expect(said()).toEqual([now, 'The folder changed meanwhile.'])
  })

  it('does not say there are no runs before they were read', async () => {
    listed.groups = []
    listed.unread = true
    await act(async () => root.render(<RunsPane active />))
    expect(host.querySelector('.yl-pane__body')?.textContent).toBe('')
    listed.unread = false
    await act(async () => root.render(<RunsPane active={true} key="read" />))
    expect(host.querySelector('.yl-pane__body')?.textContent).toContain('No parallel runs here')
  })

  it('puts the command before what is typed in the chat box, once', async () => {
    listed.groups = []
    // The test page has no editing commands: the box writes the words itself then.
    Object.assign(document, { execCommand: () => false })
    const page = document.createElement('div')
    page.innerHTML =
      '<div inert><div class="yl-chat__field" contenteditable="true"></div></div><div class="yl-chat__field" contenteditable="true">fix the login</div>'
    document.body.append(page)
    const [behind, field] = page.querySelectorAll('.yl-chat__field')
    await act(async () => root.render(<RunsPane active />))
    const put = host.querySelector<HTMLButtonElement>('.yl-empty button')!
    await act(async () => put.click())
    await act(async () => put.click())
    expect(field!.textContent).toBe('/parallel 3 fix the login')
    expect(behind!.textContent).toBe('')
    page.remove()
  })

  it('says where the changes go and what happens to the others before keeping', async () => {
    const target = { folder: 'E:\\work\\shop', branch: 'main' }
    listed.groups = [group([run(1), run(2)], { target, startTarget: target })]
    await act(async () => root.render(<RunsPane active />))
    await act(async () => buttons('Keep')[0]!.click())
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'Its changes go to shop on main. The other runs stop, and their work stays on its own branches. Files Git ignores aren’t kept.',
    )
    await act(async () => confirm().click())
    // The folder and branch it named go along, so a change meanwhile is refused.
    expect(listed.kept).toEqual([['g1', 'th-1', target]])
  })

  it('names the new branch when the folder switched since the runs started', () => {
    const moved = group([run(1)], {
      target: { folder: 'E:/shop', branch: 'feature' },
      startTarget: { folder: 'E:/shop', branch: 'main' },
    })
    expect(keepQuestion(moved)).toBe(
      'Its changes go to shop on feature, not shop on main as when the runs started. The other runs stop, and their work stays on its own branches. Files Git ignores aren’t kept.',
    )
  })

  it('shows a run whose prompt was never confirmed as not confirmed, not failed', async () => {
    listed.groups = [group([run(1, { state: 'unconfirmed' })])]
    await act(async () => root.render(<RunsPane active />))
    expect(host.querySelector('.yl-task__from')?.textContent).toBe('Not confirmed')
  })

  it('says which run was kept and offers no more keeping', async () => {
    listed.groups = [
      group(
        [
          run(1, { checkoutRemoved: true, branch: 'harness/aaaa1111' }),
          run(2, {
            state: 'stopped',
            checkoutRemoved: true,
            branch: 'harness/bbbb2222',
            saved: { branch: 'harness/bbbb2222', commit: 'c'.repeat(40) },
          }),
          run(3, {
            checkout: 'E:/trees/cccc',
            branch: 'harness/cccc3333',
            cleanupError:
              'Its work could not be saved, so its checkout stays: its checkout is not on a branch',
          }),
        ],
        { kept: 'th-1', keptInto: { folder: 'E:\\work\\shop', branch: 'feature' } },
      ),
    ]
    await act(async () => root.render(<RunsPane active />))
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'Kept run 1. Its changes are in shop on feature.',
    )
    // Where every other run's work is now, or why its checkout stayed.
    const where = [...host.querySelectorAll('.yl-prun__where')].map((one) => one.textContent)
    expect(where).toEqual([
      'On harness/bbbb2222',
      'Its work could not be saved, so its checkout stays: its checkout is not on a branch',
    ])
    expect(buttons('Keep')).toHaveLength(0)
    expect(host.querySelector('.yl-task__from')?.textContent).toBe('Kept')
    // Its changes went to the chat's folder: the kept row counts none.
    expect(host.querySelector('.yl-prun')?.querySelector('.yl-task__when')).toBeNull()
  })
})

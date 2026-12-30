// @vitest-environment happy-dom
import type { PrAction, PrState, PullRequest } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

/** The pull request as GitHub has it, and what was done to it. */
const github = vi.hoisted(() => ({
  state: {} as Partial<PrState>,
  acts: [] as PrAction[],
}))
vi.mock('../features/git/where', () => ({ real: () => true }))
vi.mock('../features/git/prs', async (actual) => ({
  ...(await actual<typeof import('../features/git/prs')>()),
  readPr: async () => ({ state: github.state }),
  actOnPr: async (_repo: string, _number: number, action: PrAction) => {
    github.acts.push(action)
    return { ok: true }
  },
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { PrActions } = await import('./Actions')

const HEAD = 'a'.repeat(40)
const state = (over: Partial<PrState> = {}): PrState => ({
  head: HEAD,
  state: 'open',
  draft: false,
  mine: false,
  mergeable: 'yes',
  merge: 'clean',
  methods: ['merge', 'squash'],
  deletesBranch: false,
  canPush: true,
  checks: 2,
  failing: 0,
  base: 'main',
  branch: 'feature',
  details: { base: 'main', reviewers: [], assignees: [], labels: [] },
  ...over,
})
const pr = {
  url: 'https://github.com/owner/app/pull/12',
  repo: 'owner/app',
  number: 12,
  updated: 1,
} as PullRequest

let root: Root
let place: HTMLElement
const flush = () =>
  act(async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve()
  })
const draw = async (now: Partial<PrState>) => {
  github.state = state(now)
  await act(async () => root.render(<PrActions pr={pr} reads={0} onSay={() => {}} />))
  await flush()
}
const button = (words: string) =>
  [...place.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[role="option"], [role="menuitemradio"]')].map(
    (one) => one.textContent ?? '',
  )
const more = async () => {
  await act(async () => place.querySelector<HTMLElement>('[aria-label="More"]')!.click())
  await flush()
  expect(document.querySelector('[role="dialog"][aria-label="More"]')).not.toBeNull()
  return rows()
}

beforeEach(() => {
  github.acts = []
  place = document.createElement('div')
  // Menus open in the shell.
  place.className = 'nd'
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
})

describe('Run checks again', () => {
  it('is only in More with write access: GitHub refuses it from anyone else', async () => {
    await draw({ failing: 1 })
    expect(await more()).toEqual(
      expect.arrayContaining(['Run failed checks again', 'Run all checks again']),
    )
    await act(async () => root.unmount())
    root = createRoot(place)
    await draw({ failing: 1, canPush: false, mine: true })
    const rows = await more()
    expect(rows).not.toContain('Run failed checks again')
    expect(rows).not.toContain('Run all checks again')
  })
})

describe('Merge when ready', () => {
  // GitHub merges at once in these: nothing the base requires is missing.
  it.each(['clean', 'unstable', 'has_hooks', 'unknown'])(
    'is not in More while there is nothing to wait for (%s): Merge asks first',
    async (merge) => {
      await draw({ merge, failing: 1 })
      expect(await more()).not.toContain('Merge when ready')
      await act(async () => button('Merge')!.click())
      expect(place.textContent).toContain('Merge #12 into main?')
      expect(github.acts).toEqual([])
    },
  )

  it.each(['blocked', 'behind'])('is in More while its base holds it back (%s)', async (merge) => {
    await draw({ merge })
    expect(await more()).toContain('Merge when ready')
  })

  it('is not in More with conflicts, which waiting does not solve', async () => {
    await draw({ merge: 'blocked', mergeable: 'conflicts' })
    expect(await more()).not.toContain('Merge when ready')
  })

  it('stays in More, on, once it merges by itself, to turn it off', async () => {
    await draw({ merge: 'blocked', autoMerge: 'squash' })
    expect(await more()).toContain('Merge when ready')
    await act(async () => button('Turn off')!.click())
    expect(github.acts).toEqual([{ type: 'auto-merge', head: HEAD }])
  })
})

// The button that asks goes as it asks, and the keyboard went with it: Escape left the question up,
// or, from one of its buttons, the whole page.
describe('the question before a merge', () => {
  const ask = async () => {
    await draw({})
    button('Merge')!.focus()
    await act(async () => button('Merge')!.click())
  }
  const question = () => place.querySelector<HTMLElement>('.f-git-pr-ask')!

  it('takes the keyboard, and gives it back to Merge on Cancel', async () => {
    await ask()
    expect(document.activeElement).toBe(button('Cancel'))
    await act(async () => button('Cancel')!.click())
    expect(document.activeElement).toBe(place.querySelector('.f-git-pr-go'))
    expect(github.acts).toEqual([])
  })

  it('is what Escape closes, and nothing further out', async () => {
    await ask()
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => question().querySelector('button')!.dispatchEvent(escape))
    expect(escape.defaultPrevented).toBe(true)
    expect(place.querySelector('.f-git-pr-go')).not.toBeNull()
    expect(document.activeElement).toBe(place.querySelector('.f-git-pr-go'))
  })
})

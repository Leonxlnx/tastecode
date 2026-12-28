// @vitest-environment happy-dom
import type { PrAction, PrDetails, PrOptions, PullRequest } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

/** GitHub: who and what the pull request has, what can be picked, and the answers to come. */
const github = vi.hoisted(() => ({
  details: {} as PrDetails,
  options: [] as { options?: PrOptions; error?: string }[],
  acts: [] as { action: PrAction; answer: (done: { ok: boolean; error?: string }) => void }[],
  reads: 0,
}))
vi.mock('../features/git/where', () => ({ real: () => true }))
vi.mock('../features/git/prs', async (actual) => ({
  ...(await actual<typeof import('../features/git/prs')>()),
  readPr: async () => {
    github.reads += 1
    return { state: { state: 'open', canPush: true, details: github.details } }
  },
  readPrOptions: async () =>
    github.options.length > 1 ? github.options.shift()! : github.options[0]!,
  actOnPr: (_repo: string, _number: number, action: PrAction) =>
    new Promise((answer) => github.acts.push({ action, answer })),
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { PrDetailsSection } = await import('./Details')

const options = (over: Partial<PrOptions> = {}): PrOptions => ({
  reviewers: ['author', 'mara', 'sam'],
  assignees: ['author', 'mara'],
  labels: ['bug', 'docs'],
  milestones: ['v1'],
  bases: ['main', 'next'],
  missing: [],
  ...over,
})

let root: Root
let place: HTMLElement
let repos = 0
const flush = () =>
  act(async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve()
  })
const draw = async () => {
  // A repository of its own, as what can be picked is kept for each.
  const pr = { repo: `owner/app-${++repos}`, number: 12, author: 'author', state: 'open' }
  await act(async () =>
    root.render(
      <PrDetailsSection pr={pr as PullRequest} reads={0} onSay={() => {}} onChanged={() => {}} />,
    ),
  )
  await flush()
}
const row = (label: string) =>
  [...place.querySelectorAll<HTMLElement>('.f-git-detail')]
    .find((one) => one.textContent?.startsWith(label))!
    .querySelector<HTMLElement>('.f-git-detail-pick')!
const press = async (label: string) => {
  await act(async () => row(label).click())
  await flush()
}
const choices = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
const names = () => choices().map((one) => one.querySelector('.yl-dd__label')!.textContent)
const pick = async (name: string) => {
  const found = choices().find((one) => one.textContent?.includes(name))
  if (!found) throw new Error(`no ${name} in ${names().join(', ')}`)
  await act(async () => found.click())
  await flush()
}
const answer = async (at: number, done: { ok: boolean; error?: string }) => {
  await act(async () => github.acts[at]!.answer(done))
  await flush()
}

beforeEach(() => {
  github.details = { base: 'main', reviewers: ['mara'], assignees: [], labels: [] }
  github.options = [{ options: options() }]
  github.acts = []
  github.reads = 0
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

describe('what can be picked for a pull request', () => {
  it('is read again when the menu opens after a list could not be read', async () => {
    // The page asks as it comes up, and the menu again.
    const missing = { options: options({ labels: [], missing: ['labels'] }) }
    github.options = [missing, missing, { options: options() }]
    await draw()
    await press('Labels')
    expect(names()).toEqual([])
    expect(place.querySelector('[role="alert"]')?.textContent).toContain('labels')
    await press('Labels')
    await press('Labels')
    expect(names()).toEqual(['bug', 'docs'])
    // The words fade as their room closes, out of reach.
    expect(place.querySelector('[role="alert"]')?.closest('[inert]')).not.toBeNull()
    await act(async () => new Promise((done) => setTimeout(done, 300)))
    expect(place.querySelector('[role="alert"]')).toBeNull()
  })

  it('has what was made on GitHub since, and keeps the last lists while that is read', async () => {
    github.options = [
      { options: options() },
      { options: options() },
      { options: options({ labels: ['bug', 'docs', 'new'] }) },
      { options: options({ labels: [], missing: ['labels'] }) },
    ]
    await draw()
    await press('Labels')
    expect(names()).toEqual(['bug', 'docs'])
    await press('Labels')
    await press('Labels')
    expect(names()).toEqual(['bug', 'docs', 'new'])
    // One failed read later: still the last known ones.
    await press('Labels')
    await press('Labels')
    expect(names()).toEqual(['bug', 'docs', 'new'])
  })

  it('leaves the author out of the reviewers, whom GitHub refuses', async () => {
    await draw()
    await press('Reviewers')
    expect(names()).toEqual(['mara', 'sam'])
  })
})

describe('changing who and what a pull request has', () => {
  it('takes back what GitHub refused, says why, and reads it again', async () => {
    await draw()
    await press('Reviewers')
    await pick('sam')
    expect(row('Reviewers').textContent).toContain('mara, sam')
    const before = github.reads
    await answer(0, { ok: false, error: 'Sam cannot review here.' })
    expect(row('Reviewers').textContent).not.toContain('sam')
    expect(place.querySelector('[role="alert"]')?.textContent).toBe('Sam cannot review here.')
    expect(github.reads).toBe(before + 1)
    // Picked again it is asked again, not taken off.
    await pick('sam')
    expect(github.acts[1]!.action).toMatchObject({ add: ['sam'], remove: [] })
  })

  it('keeps two quick picks, also while the first one is read again', async () => {
    await draw()
    await press('Labels')
    await pick('bug')
    await pick('docs')
    expect(row('Labels').textContent).toContain('bug, docs')
    github.details = { ...github.details, labels: ['bug'] }
    await answer(0, { ok: true })
    expect(row('Labels').textContent).toContain('bug, docs')
    github.details = { ...github.details, labels: ['bug', 'docs'] }
    await answer(1, { ok: true })
    expect(row('Labels').textContent).toContain('bug, docs')
  })
})

import type { PullRequest, PullRequestDetail } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import {
  LIST_RUNNING_MS,
  LIST_STILL_MS,
  listAgainIn,
  lookAgainIn,
  RUNNING_MS,
  SOON_MS,
  STILL_MS,
  type Looked,
} from './pace'

const detail = (over: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  url: 'https://github.com/owner/app/pull/1',
  body: '',
  created: 1,
  commits: 1,
  comments: 0,
  changed: 0,
  files: [],
  labels: [],
  mergeable: 'yes',
  checks: [],
  checksTotal: 0,
  rollup: '',
  reviews: [],
  ...over,
})
const looked = (over: Partial<Looked> = {}): Looked => ({
  detail: detail(),
  failures: 0,
  looks: 1,
  changed: false,
  ...over,
})
const checks = (state: 'pending' | 'passing') =>
  detail({ checks: [{ name: 'build', state }], checksTotal: 1, rollup: state })

describe('how soon a pull request is read again on its own', () => {
  it('is every twenty seconds while checks run, also ones past the first hundred', () => {
    expect(lookAgainIn('open', looked({ detail: checks('pending') }))).toBe(RUNNING_MS)
    expect(
      lookAgainIn('open', looked({ detail: { ...checks('passing'), rollup: 'pending' } })),
    ).toBe(RUNNING_MS)
  })

  it('is seconds while GitHub works out whether it conflicts, then slower', () => {
    const unknown = { detail: detail({ mergeable: 'unknown' }) }
    expect(lookAgainIn('open', looked({ ...unknown, looks: 1 }))).toBe(SOON_MS)
    expect(lookAgainIn('open', looked({ ...unknown, looks: 3 }))).toBe(SOON_MS)
    expect(lookAgainIn('open', looked({ ...unknown, looks: 4 }))).toBe(RUNNING_MS)
  })

  it('is seconds after a change made here: its checks start a moment later', () => {
    expect(lookAgainIn('open', looked({ changed: true }))).toBe(SOON_MS)
    expect(lookAgainIn('open', looked({ changed: true, looks: 4 }))).toBe(STILL_MS)
  })

  it('is rare while it is open and nothing moves', () => {
    expect(lookAgainIn('open', looked())).toBe(STILL_MS)
    expect(lookAgainIn('draft', looked({ detail: checks('passing') }))).toBe(STILL_MS)
  })

  it('is never once it is merged or closed, but for checks still running', () => {
    // GitHub answers UNKNOWN for a merged one for ever.
    expect(lookAgainIn('merged', looked({ detail: detail({ mergeable: 'unknown' }) }))).toBeNull()
    expect(lookAgainIn('closed', looked({ changed: true }))).toBeNull()
    expect(lookAgainIn('merged', looked({ detail: checks('pending') }))).toBe(RUNNING_MS)
  })

  it('is less and less often while GitHub does not answer, whatever it said before', () => {
    const times = [1, 2, 3, 4, 5, 9].map((failures) =>
      lookAgainIn('open', looked({ failures, detail: checks('pending') })),
    )
    expect(times).toEqual([20_000, 40_000, 80_000, 160_000, 300_000, 300_000])
    expect(lookAgainIn('open', looked({ failures: 1, detail: null }))).toBe(20_000)
  })
})

describe('how soon the list is read again on its own', () => {
  const row = (over: Partial<PullRequest>) =>
    ({ state: 'open', checks: 'passing', ...over }) as PullRequest

  it('is every minute while checks run on an open one, or after a failure, else every five', () => {
    expect(listAgainIn([row({}), row({ checks: 'pending' })], false)).toBe(LIST_RUNNING_MS)
    expect(listAgainIn([row({ state: 'merged', checks: 'pending' })], false)).toBe(LIST_STILL_MS)
    expect(listAgainIn([], false)).toBe(LIST_STILL_MS)
    expect(listAgainIn([], true)).toBe(LIST_RUNNING_MS)
  })
})

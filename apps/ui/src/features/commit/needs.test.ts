// @vitest-environment happy-dom
import type { PullRequest } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { needsFix, wantsReview } from './needs'

const pr = (more: Partial<PullRequest>) =>
  ({
    url: 'https://github.com/o/r/pull/1',
    state: 'open',
    mine: true,
    reviewing: false,
    review: '',
    checks: 'passing',
    ...more,
  }) as unknown as PullRequest

beforeEach(() => {
  localStorage.clear()
  vi.resetModules()
})

describe('what a pull request needs of you', () => {
  it('is a review while it is your turn', () => {
    expect(wantsReview(pr({ reviewing: true }))).toBe(true)
    expect(wantsReview(pr({ reviewing: true, review: 'changes' }))).toBe(false)
    expect(wantsReview(pr({ reviewing: true, state: 'merged' }))).toBe(false)
    expect(wantsReview(pr({}))).toBe(false)
  })

  it('is a repair where the checks of your own failed', () => {
    expect(needsFix(pr({ checks: 'failing' }))).toBe(true)
    expect(needsFix(pr({ checks: 'failing', reviewing: true }))).toBe(false)
    expect(needsFix(pr({ checks: 'failing', state: 'closed' }))).toBe(false)
    // One you reviewed is not yours to repair.
    expect(needsFix(pr({ checks: 'failing', mine: false }))).toBe(false)
  })

  it('is counted from the list as it was read last, and forgotten after a day', async () => {
    const first = await import('./needs')
    first.tellNeeds([pr({ reviewing: true }), pr({ checks: 'failing' }), pr({})])
    const kept = JSON.parse(localStorage.getItem('yolren.prs.needs')!) as { count: number }
    expect(kept.count).toBe(2)
    expect(first.pullRequestNeeds()).toBe(2)
    vi.setSystemTime(Date.now() + 25 * 3_600_000)
    vi.resetModules()
    const later = await import('./needs')
    expect(later.pullRequestNeeds()).toBe(0)
    vi.useRealTimers()
  })
})

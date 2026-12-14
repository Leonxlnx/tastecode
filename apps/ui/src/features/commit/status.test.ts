import type { PullRequestCheck, RepoPullRequest } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../host', () => ({ host: { available: false }, request: vi.fn() }))

const { CHECKS_RUNNING_MS, OPEN_MS, failingChecks, fixMessage, readAgainIn, statusOf } =
  await import('./status')

const pr = (over: Partial<RepoPullRequest> = {}): RepoPullRequest => ({
  repo: 'owner/app',
  number: 12,
  title: 'Add the thing',
  url: 'https://github.com/owner/app/pull/12',
  state: 'open',
  checks: 'failing',
  branch: 'feature',
  base: 'main',
  ...over,
})
const check = (name: string, over: Partial<PullRequestCheck> = {}): PullRequestCheck => ({
  name,
  state: 'failing',
  workflow: 'CI',
  url: `https://github.com/owner/app/actions/runs/1/job/${name.length}`,
  ...over,
})

describe('readAgainIn: how soon the pull request is read again on its own', () => {
  it('every minute while checks run, every five while it’s open', () => {
    expect(readAgainIn(pr({ checks: 'pending' }))).toBe(CHECKS_RUNNING_MS)
    expect(readAgainIn(pr({ state: 'draft', checks: 'pending' }))).toBe(CHECKS_RUNNING_MS)
    for (const checks of ['failing', 'passing', ''] as const)
      expect(readAgainIn(pr({ checks }))).toBe(OPEN_MS)
  })

  it('never for a merged or closed one, or a branch with none', () => {
    expect(readAgainIn(pr({ state: 'merged', checks: '' }))).toBeNull()
    expect(readAgainIn(pr({ state: 'closed', checks: '' }))).toBeNull()
    expect(readAgainIn(undefined)).toBeNull()
  })
})

describe('statusOf: what the line says', () => {
  it('names the failed check, and how many more failed', () => {
    expect(statusOf(pr(), [check('build')]).checks).toEqual({
      state: 'failing',
      words: 'build failed',
    })
    expect(statusOf(pr(), [check('build'), check('lint'), check('e2e')]).checks?.words).toBe(
      'build and 2 more failed',
    )
    // Until the host has said which: that they fail.
    expect(statusOf(pr(), []).checks?.words).toBe('Checks failing')
  })

  it('says checks run or passed, and nothing when there are none', () => {
    expect(statusOf(pr({ checks: 'pending' }), []).checks?.words).toBe('Checks running')
    expect(statusOf(pr({ checks: 'passing' }), []).checks?.words).toBe('Checks passed')
    expect(statusOf(pr({ checks: '' }), [])).toEqual({})
  })

  it('carries the review, and says nothing of a merged or closed pull request', () => {
    expect(statusOf(pr({ checks: '', review: 'changes' }), []).review).toEqual({
      state: 'changes',
      words: 'Changes asked',
    })
    expect(statusOf(pr({ review: 'approved' }), []).review?.words).toBe('Approved')
    expect(statusOf(pr({ review: 'required' }), []).review?.words).toBe('Review required')
    expect(statusOf(pr({ state: 'merged', review: 'approved' }), [check('build')])).toEqual({})
    expect(failingChecks(pr({ state: 'closed' }))).toBe(false)
    expect(failingChecks(pr())).toBe(true)
  })
})

describe('fixMessage: the one message Fix CI sends', () => {
  it('names the check, its pull request and job, and quotes the end of its log', () => {
    const text = fixMessage(pr(), [check('check (windows-latest)')], {
      text: 'FAIL src/a.test.ts\nError: Process completed with exit code 1.',
    })
    expect(text).toBe(
      [
        'The check "check (windows-latest)" (CI) failed on pull request #12 (https://github.com/owner/app/pull/12).',
        'Its job: https://github.com/owner/app/actions/runs/1/job/22',
        '',
        'The last lines of its log:',
        '',
        '```',
        'FAIL src/a.test.ts',
        'Error: Process completed with exit code 1.',
        '```',
        '',
        'Find the cause, fix it on this branch, and push the fix so the checks run again.',
      ].join('\n'),
    )
  })

  it('lists the other failed checks, and fences a log that has fences of its own', () => {
    const text = fixMessage(pr(), [check('build', { workflow: 'build' }), check('lint')], {
      text: 'a\n```\nb',
    })
    expect(text).toContain('The check "build" failed on')
    expect(text).toContain('Also failing: "lint" (CI).')
    expect(text).toContain('````\na\n```\nb\n````')
  })

  it('says why there’s no log, and still asks for the fix', () => {
    const text = fixMessage(pr(), [check('deploy', { url: undefined, workflow: undefined })], {
      error: 'Only a GitHub Actions job has a log to read here.',
    })
    expect(text).not.toContain('Its job:')
    expect(text).toContain(
      'Its log couldn’t be read here: Only a GitHub Actions job has a log to read here.',
    )
    expect(text).toMatch(/push the fix so the checks run again\.$/)
    expect(fixMessage(pr(), [check('deploy')], {})).toContain('Its log couldn’t be read here.')
  })
})

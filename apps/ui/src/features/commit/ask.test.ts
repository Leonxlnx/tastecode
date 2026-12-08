import type { PullRequest } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { withAsked, type AskedPullRequest } from './ask'

const asked: AskedPullRequest = {
  repo: 'owner/app',
  number: 12,
  url: 'https://github.com/owner/app/pull/12',
  title: 'Add the thing',
  branch: 'feature',
  base: 'main',
  draft: true,
  folder: 'E:/work/app',
}

const row = (over: Partial<PullRequest> = {}): PullRequest => ({
  url: 'https://github.com/owner/app/pull/3',
  number: 3,
  title: 'Older',
  repo: 'owner/app',
  author: 'someone',
  state: 'open',
  updated: 1,
  branch: 'older',
  base: 'main',
  added: 4,
  removed: 1,
  review: '',
  checks: 'passing',
  mine: false,
  reviewing: false,
  ...over,
})

describe('opening a pull request on its page', () => {
  it('takes GitHub’s own row when the list has it', () => {
    const there = row({ url: asked.url, number: 12, title: 'From GitHub' })
    const { list, row: found } = withAsked({ state: 'ok', prs: [row(), there] }, asked)
    expect(found).toBe(there)
    expect(list.prs).toHaveLength(2)
  })

  it('draws a row from what’s known until GitHub’s list has it, and makes nothing up', () => {
    const { list, row: made } = withAsked({ state: 'ok', prs: [row()], login: 'me' }, asked)
    expect(list.prs[0]).toBe(made)
    expect(made).toMatchObject({
      url: asked.url,
      number: 12,
      title: 'Add the thing',
      repo: 'owner/app',
      author: 'me',
      state: 'draft',
      branch: 'feature',
      base: 'main',
      mine: true,
      folder: 'E:/work/app',
      checks: '',
      review: '',
    })
  })

  it('opens nothing when the list couldn’t be read (no gh, signed out)', () => {
    const answer = { state: 'signed-out' as const, prs: [] }
    expect(withAsked(answer, asked)).toEqual({ list: answer, row: null })
  })
})

import type { PullRequest } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import type { PullRequests } from '../../connect'
import { findAsked, type AskedPullRequest } from './ask'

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

/** A list that answers these, one per read (the last again after that). */
function reads(...answers: PullRequests[]) {
  let at = 0
  const read = async () => answers[Math.min(at++, answers.length - 1)]!
  return { read, count: () => at }
}

describe('opening a pull request on its page', () => {
  it('takes GitHub’s own row when the list has it', async () => {
    const there = row({ url: asked.url, number: 12, title: 'From GitHub' })
    const list = reads({ state: 'ok', prs: [row(), there] })
    expect(await findAsked(list.read, asked, [0, 0])).toEqual({
      list: { state: 'ok', prs: [row(), there] },
      row: there,
    })
    expect(list.count()).toBe(1)
  })

  it('reads again while GitHub’s search doesn’t have it yet', async () => {
    const there = row({ url: asked.url, number: 12 })
    const list = reads({ state: 'ok', prs: [row()] }, { state: 'ok', prs: [there, row()] })
    expect((await findAsked(list.read, asked, [0, 1, 1])).row).toBe(there)
    expect(list.count()).toBe(2)
  })

  it('makes no row up when it never comes', async () => {
    const list = reads({ state: 'ok', prs: [row()] })
    const found = await findAsked(list.read, asked, [0, 1])
    expect(found.row).toBeNull()
    expect(found.list.prs).toHaveLength(1)
    expect(list.count()).toBe(2)
  })

  it('stops when the list can’t be read (no gh, signed out)', async () => {
    const list = reads({ state: 'signed-out', prs: [] })
    expect(await findAsked(list.read, asked, [0, 1, 1])).toEqual({
      list: { state: 'signed-out', prs: [] },
      row: null,
    })
    expect(list.count()).toBe(1)
  })
})

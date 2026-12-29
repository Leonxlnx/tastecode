import { expect, it } from 'vitest'
import type { PullRequestDetail, PullRequestListResult, PullRequestFile } from '@harness/contracts'
import { choices, actionFor, target } from './pull-requests'
import { detailView, listView, patchFile, stateOf } from '../view/pull-requests'

const d = {
  state: 'OPEN',
  relationship: 'reviewing',
  permissions: { canPush: true, canAdmin: false },
  headRefOid: 'new',
  baseRefOid: 'old',
  baseRefName: 'main',
  mergeStateStatus: 'CLEAN',
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeMethods: { merge: true, squash: false, rebase: true, deleteBranchOnMerge: false },
  author: { login: 'me' },
  requestedReviewers: [],
  reviewers: [],
  reviews: [],
  comments: [],
  reviewThreads: [],
  checks: [],
} as unknown as PullRequestDetail
const ids = (props: Partial<PullRequestDetail>) => choices({ ...d, ...props }).map((c) => c.id)
const request = { type: 'git.action', head: 'new', base: 'old', baseName: 'main', choice: 'merge' }

it('offers only enabled methods and binds a merge to the reviewed revision', () => {
  expect(ids({})).toEqual(['comment', 'merge', 'rebase', 'reviewers', 'draft', 'close'])
  expect(actionFor(d, request)).toEqual({
    type: 'merge',
    method: 'merge',
    expectedHeadOid: 'new',
    deleteBranch: false,
  })
  for (const field of ['head', 'base', 'baseName', 'choice'])
    expect(() => actionFor(d, { ...request, [field]: 'changed' })).toThrow('changed')
  expect(ids({ mergeable: 'UNKNOWN' })).not.toContain('merge')
  expect(ids({ mergeable: 'CONFLICTING', mergeStateStatus: 'BLOCKED' })).not.toContain('auto-merge')
  expect(ids({ mergeStateStatus: 'BEHIND' })).toContain('update')
  expect(ids({ mergeStateStatus: 'BLOCKED' })).toContain('auto-rebase')
  expect(ids({ autoMerge: { mergeMethod: 'MERGE' } })).toContain('disable')
})
it('honors write access, state and draft status', () => {
  expect(ids({ permissions: { canPush: false, canAdmin: false } })).toEqual(['comment'])
  expect(ids({ state: 'MERGED' })).toEqual(['comment'])
  expect(ids({ state: 'CLOSED' })).toEqual(['comment', 'reopen'])
  expect(ids({ isDraft: true })).toEqual(['comment', 'reviewers', 'draft', 'close'])
  expect(actionFor({ ...d, isDraft: true }, { ...request, choice: 'draft' })).toEqual({
    type: 'set_draft',
    draft: false,
  })
  expect(stateOf({ ...d, isDraft: true, state: 'CLOSED' })).toBe('Closed')
  expect(stateOf({ ...d, isDraft: true })).toBe('Draft')
  expect(detailView({ ...d, mergeable: 'CONFLICTING' }).status).toContain('conflicts')
})
it('does not replace other reviewers, invert a stale request, or accept an empty comment', () => {
  const add = { ...request, choice: 'reviewers', text: 'pat', remove: false }
  expect(actionFor(d, add)).toMatchObject({ addReviewers: ['pat'], removeReviewers: [] })
  const asked = { ...d, requestedReviewers: [{ login: 'pat', isBot: false }] }
  expect(() => actionFor(asked, add)).toThrow('reviewers changed')
  expect(actionFor(asked, { ...add, remove: true })).toMatchObject({
    addReviewers: [],
    removeReviewers: ['pat'],
  })
  expect(() => actionFor(d, { ...request, choice: 'comment', text: '  ' })).toThrow()
  expect(() => target({ ...request, number: 1, repository: '../repo' })).toThrow()
})
it('explains setup and separates closed, waiting and authored requests', () => {
  const list: PullRequestListResult = {
    items: [],
    account: { available: false, authenticated: false },
    truncated: false,
    fetchedAt: 0,
  }
  expect(listView(list).notice).toContain('Install')
  list.account.available = true
  expect(listView(list).notice).toContain('sign in')
  list.account.authenticated = true
  list.items = [
    d,
    { ...d, state: 'MERGED' },
    { ...d, relationship: 'authored' },
    { ...d, reviewDecision: 'CHANGES_REQUESTED' },
  ]
  expect(listView(list).items.map((i) => i.group)).toEqual([
    'Needs your review',
    'Merged and closed',
    'Yours',
    'Waiting for the author',
  ])
})
it('maps unified hunks into the existing review line model', () => {
  const file = patchFile({
    patch: '@@ -4,2 +5,2 @@ context\n a\n-b\n+c\n\\ No newline at end of file\n@@ -8 +9 @@\n-x\n+y',
  } as PullRequestFile)
  expect(file.hunks[0]?.lines).toEqual([
    { kind: 'context', oldLine: 4, newLine: 5, text: 'a' },
    { kind: 'deletion', oldLine: 5, text: 'b' },
    { kind: 'addition', newLine: 6, text: 'c', noNewlineAtEnd: true },
  ])
  expect(file.hunks[1]?.lines[1]).toMatchObject({ newLine: 9 })
  expect(patchFile({} as PullRequestFile).hunks).toEqual([])
})

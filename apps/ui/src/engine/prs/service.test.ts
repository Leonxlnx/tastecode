import { methods } from '@harness/contracts'
import type { HostMessage, PrAction } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every answer against the real protocol, so
// what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { MethodName } from '../core/dev'
import type { PullRequestDetail } from '../core/dev-prs'
import { actionOf, createPrService, PR_WORDS, stateOf } from './service'

const HEAD = 'a'.repeat(40)

const detail = (over: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  id: 'PR_1',
  repository: 'owner/app',
  number: 12,
  title: 'Add the thing',
  url: 'https://github.com/owner/app/pull/12',
  author: { login: 'someone', isBot: false },
  updatedAt: '2026-12-08T10:00:00Z',
  isDraft: false,
  state: 'OPEN',
  additions: 10,
  deletions: 2,
  commentsCount: 0,
  headRefName: 'feature',
  baseRefName: 'main',
  mergeStateStatus: 'CLEAN',
  relationship: 'reviewing',
  body: '',
  createdAt: '2026-12-08T09:00:00Z',
  headRefOid: HEAD,
  baseRefOid: 'b'.repeat(40),
  changedFiles: 2,
  mergeable: 'MERGEABLE',
  maintainerCanModify: false,
  reviewers: [],
  requestedReviewers: [],
  assignees: [],
  labels: [],
  checks: [
    { name: 'build', state: 'success' },
    { name: 'test', state: 'failure' },
  ],
  comments: [],
  reviews: [],
  reviewThreads: [],
  reviewThreadsTruncated: false,
  permissions: { canPush: true, canAdmin: false },
  mergeMethods: { merge: true, rebase: false, squash: true, deleteBranchOnMerge: true },
  ...over,
})

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function engine(answers: Answers = {}) {
  const resolver: TestRequestResolver = (method, params) => {
    // What the engine asks must be what the server takes.
    methods[method].params.parse(params)
    const answer = answers[method]
    if (!answer) throw new Error(`unknown method: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const told: HostMessage[] = []
  const service = createPrService({
    connection: createConnection(transport),
    emit: (message) => told.push(message),
  })
  const answered = async () => {
    for (let i = 0; i < 50 && told.length === 0; i++) await new Promise((r) => setTimeout(r, 0))
    return told
  }
  const asked = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  return { service, answered, asked }
}

describe('stateOf', () => {
  it('reads what can be done from the server’s pull request', () => {
    expect(stateOf(detail())).toEqual({
      head: HEAD,
      state: 'open',
      draft: false,
      mine: false,
      mergeable: 'yes',
      merge: 'clean',
      methods: ['merge', 'squash'],
      deletesBranch: true,
      canPush: true,
      checks: 2,
      failing: 1,
      base: 'main',
      branch: 'feature',
      details: { base: 'main', reviewers: [], assignees: [], labels: [] },
    })
  })

  it('knows your own, a draft, conflicts, auto-merge and a merged one', () => {
    const state = stateOf(
      detail({
        relationship: 'authored',
        isDraft: true,
        mergeable: 'CONFLICTING',
        autoMerge: { mergeMethod: 'SQUASH' },
      }),
    )
    expect(state).toMatchObject({
      mine: true,
      draft: true,
      mergeable: 'conflicts',
      autoMerge: 'squash',
    })
    expect(stateOf(detail({ state: 'MERGED' })).state).toBe('merged')
    expect(stateOf(detail({ mergeable: 'UNKNOWN' })).mergeable).toBe('unknown')
  })
})

describe('actionOf', () => {
  it('binds a merge to the head that was shown, and leaves branch deletion to GitHub', () => {
    expect(actionOf({ type: 'merge', method: 'squash', head: HEAD })).toEqual({
      type: 'merge',
      method: 'squash',
      deleteBranch: false,
      expectedHeadOid: HEAD,
    })
  })

  it('turns auto-merge on with a way, and off without one', () => {
    expect(actionOf({ type: 'auto-merge', method: 'merge', head: HEAD })).toEqual({
      type: 'enable_auto_merge',
      method: 'merge',
      expectedHeadOid: HEAD,
    })
    expect(actionOf({ type: 'auto-merge', head: HEAD })).toEqual({ type: 'disable_auto_merge' })
  })

  it('a comment goes on the conversation; a verdict is a review on the head', () => {
    expect(
      actionOf({ type: 'review', verdict: 'comment', body: ' Looks fine ', head: HEAD }),
    ).toEqual({
      type: 'comment',
      body: 'Looks fine',
    })
    expect(actionOf({ type: 'review', verdict: 'approve', body: '', head: HEAD })).toEqual({
      type: 'review',
      verdict: 'approve',
      body: '',
      commitId: HEAD,
    })
    expect(actionOf({ type: 'review', verdict: 'changes', body: 'Rename it', head: HEAD })).toEqual(
      {
        type: 'review',
        verdict: 'request_changes',
        body: 'Rename it',
        commitId: HEAD,
      },
    )
  })

  it('refuses an empty comment or change request, and a merge with no head', () => {
    expect(actionOf({ type: 'review', verdict: 'comment', body: '  ', head: HEAD })).toBe(
      PR_WORDS.empty,
    )
    expect(actionOf({ type: 'review', verdict: 'changes', body: '', head: HEAD })).toBe(
      PR_WORDS.empty,
    )
    expect(actionOf({ type: 'merge', method: 'squash', head: '' })).toBe(PR_WORDS.act)
    expect(actionOf({ type: 'merge', method: 'fast' as never, head: HEAD })).toBe(PR_WORDS.act)
  })

  it('maps the rest one to one', () => {
    const cases: [PrAction, unknown][] = [
      [{ type: 'close' }, { type: 'close' }],
      [{ type: 'reopen' }, { type: 'reopen' }],
      [
        { type: 'draft', draft: true },
        { type: 'set_draft', draft: true },
      ],
      [
        { type: 'update-branch', rebase: false },
        { type: 'update_branch', rebase: false },
      ],
      [
        { type: 'rerun', failedOnly: true },
        { type: 'rerun_checks', failedOnly: true },
      ],
    ]
    for (const [action, server] of cases) expect(actionOf(action)).toEqual(server)
  })
})

describe('details', () => {
  it('reads who is asked, assigned and what it is labelled', () => {
    const state = stateOf(
      detail({
        requestedReviewers: [{ login: 'jules', isBot: false }],
        assignees: [{ login: 'mara', isBot: false }],
        labels: [{ name: 'api', color: 'ededed' }],
        milestone: 'v1',
      }),
    )
    expect(state.details).toEqual({
      base: 'main',
      reviewers: ['jules'],
      assignees: ['mara'],
      labels: ['api'],
      milestone: 'v1',
    })
  })

  it('turns a flip into one metadata change, the rest left alone', () => {
    expect(actionOf({ type: 'details', field: 'labels', add: ['api'], remove: [] })).toEqual({
      type: 'update_metadata',
      addReviewers: [],
      removeReviewers: [],
      addAssignees: [],
      removeAssignees: [],
      addLabels: ['api'],
      removeLabels: [],
    })
    expect(
      actionOf({ type: 'details', field: 'reviewers', add: [], remove: ['jules'] }),
    ).toMatchObject({
      removeReviewers: ['jules'],
      addReviewers: [],
    })
    expect(actionOf({ type: 'base', base: 'release' })).toMatchObject({ baseRefName: 'release' })
    expect(actionOf({ type: 'milestone', milestone: null })).toMatchObject({ milestone: null })
    expect(actionOf({ type: 'details', field: 'labels', add: [], remove: [] })).toBe(PR_WORDS.act)
  })

  it('reads what can be picked for the repository', async () => {
    const { service, answered } = engine({
      'pullRequests.metadataOptions': () => ({
        reviewers: [{ login: 'jules', isBot: false }],
        assignees: [{ login: 'mara', isBot: false }],
        labels: [{ name: 'api', color: 'ededed' }],
        milestones: [{ number: 1, title: 'v1' }],
        baseBranches: ['main', 'release'],
        unavailable: ['baseBranches'],
        truncated: false,
      }),
    })
    service.handle({ type: 'pr.options', id: 'o', repo: 'owner/app' })
    expect(await answered()).toEqual([
      {
        type: 'pr.choices',
        id: 'o',
        options: {
          reviewers: ['jules'],
          assignees: ['mara'],
          labels: ['api'],
          milestones: ['v1'],
          bases: ['main', 'release'],
          missing: ['bases'],
        },
      },
    ])
  })
})

describe('pr.read', () => {
  it('asks the server, past its cache when told to', async () => {
    const { service, answered, asked } = engine({ 'pullRequests.detail': () => detail() })
    service.handle({ type: 'pr.read', id: 'a', repo: 'owner/app', number: 12, fresh: true })
    const [told] = await answered()
    expect(told).toMatchObject({ type: 'pr.state', id: 'a', state: { head: HEAD, state: 'open' } })
    expect(asked('pullRequests.detail')).toEqual([
      { repository: 'owner/app', number: 12, refresh: true },
    ])
  })

  it('says the server’s reason when GitHub can’t be asked', async () => {
    const { service, answered } = engine({
      'pullRequests.detail': () => {
        throw new Error('Sign in to the GitHub CLI to see pull requests.')
      },
    })
    service.handle({ type: 'pr.read', id: 'b', repo: 'owner/app', number: 12 })
    expect(await answered()).toEqual([
      { type: 'pr.state', id: 'b', error: 'Sign in to the GitHub CLI to see pull requests.' },
    ])
  })

  it('asks nothing for something that isn’t a pull request', async () => {
    const { service, answered, asked } = engine({})
    service.handle({ type: 'pr.read', id: 'c', repo: '../etc', number: 12 })
    expect(await answered()).toEqual([{ type: 'pr.state', id: 'c', error: PR_WORDS.wrong }])
    expect(asked('pullRequests.detail')).toEqual([])
  })
})

describe('pr.checkout', () => {
  const ask = {
    type: 'pr.checkout',
    id: 'h',
    cwd: '/work/app',
    repo: 'owner/app',
    number: 12,
  } as const

  it('has the server put it into the folder, and names the branch it is on', async () => {
    const { service, answered, asked } = engine({
      'pullRequests.checkout': () => ({ branch: 'mara/main' }),
    })
    service.handle(ask)
    expect(await answered()).toEqual([{ type: 'pr.done', id: 'h', ok: true, branch: 'mara/main' }])
    expect(asked('pullRequests.checkout')).toEqual([
      { path: '/work/app', repository: 'owner/app', number: 12 },
    ])
  })

  it('says why it could not, as the server words it', async () => {
    const why = 'Chats are still working in this folder.'
    const { service, answered } = engine({
      'pullRequests.checkout': () => {
        throw new Error(why)
      },
    })
    service.handle(ask)
    expect(await answered()).toEqual([{ type: 'pr.done', id: 'h', ok: false, error: why }])
  })
})

describe('pr.act', () => {
  it('merges through the server and passes its words on', async () => {
    const { service, answered, asked } = engine({
      'pullRequests.action': () => ({ message: 'Pull request merged' }),
    })
    service.handle({
      type: 'pr.act',
      id: 'd',
      repo: 'owner/app',
      number: 12,
      action: { type: 'merge', method: 'squash', head: HEAD },
    })
    expect(await answered()).toEqual([
      { type: 'pr.done', id: 'd', ok: true, message: 'Pull request merged' },
    ])
    expect(asked('pullRequests.action')).toEqual([
      {
        repository: 'owner/app',
        number: 12,
        action: { type: 'merge', method: 'squash', deleteBranch: false, expectedHeadOid: HEAD },
      },
    ])
  })

  it('says why GitHub refused, as the server words it', async () => {
    const { service, answered } = engine({
      'pullRequests.action': () => {
        throw new Error(
          'The pull request head changed since you reviewed it. Review the latest commits before merging.',
        )
      },
    })
    service.handle({
      type: 'pr.act',
      id: 'e',
      repo: 'owner/app',
      number: 12,
      action: { type: 'merge', method: 'merge', head: HEAD },
    })
    expect((await answered())[0]).toEqual({
      type: 'pr.done',
      id: 'e',
      ok: false,
      error:
        'The pull request head changed since you reviewed it. Review the latest commits before merging.',
    })
  })

  it('sends nothing for an empty change request', async () => {
    const { service, answered, asked } = engine({})
    service.handle({
      type: 'pr.act',
      id: 'f',
      repo: 'owner/app',
      number: 12,
      action: { type: 'review', verdict: 'changes', body: '', head: HEAD },
    })
    expect(await answered()).toEqual([
      { type: 'pr.done', id: 'f', ok: false, error: PR_WORDS.empty },
    ])
    expect(asked('pullRequests.action')).toEqual([])
  })

  it('names an older server that has no such method', async () => {
    const { service, answered } = engine({})
    service.handle({
      type: 'pr.act',
      id: 'g',
      repo: 'owner/app',
      number: 12,
      action: { type: 'close' },
    })
    expect(await answered()).toEqual([
      { type: 'pr.done', id: 'g', ok: false, error: PR_WORDS.unsupported },
    ])
  })
})

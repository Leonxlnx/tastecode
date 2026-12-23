import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tool } from './tools'

type Ran = { code: number | null; stdout: string; stderr: string }

const tools = vi.hoisted(() => ({
  locate: vi.fn<(name: string) => Promise<Tool | null>>(),
  runTool: vi.fn<(tool: Tool, args: string[], options?: object) => Promise<Ran>>(),
  startTool: vi.fn(),
  stopTool: vi.fn(),
}))

vi.mock('./tools', () => tools)

const { listPullRequests, pullRequestDetail } = await import('./github')

const GH: Tool = { file: 'gh', env: {}, shim: false }

const run = (name: string, conclusion: string | null, status = 'COMPLETED') => ({
  __typename: 'CheckRun',
  name,
  status,
  conclusion,
  detailsUrl: `https://github.com/o/r/actions/runs/1/job/${name}`,
})

/** A pull request as the searches and the detail have it, for the list's row. */
const found = (number: number, over: object = {}) => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  state: 'OPEN',
  isDraft: false,
  updatedAt: `2026-12-13T00:00:${String(number).padStart(2, '0')}Z`,
  additions: 3,
  deletions: 1,
  headRefName: 'fix',
  baseRefName: 'main',
  reviewDecision: 'APPROVED',
  author: { login: 'mara' },
  repository: { nameWithOwner: 'o/r' },
  ...over,
})

/** The pull request GitHub's GraphQL API answers, with these check contexts on its last commit. */
function answer(contexts: object[], all: { state?: string; total?: number } = {}): Ran {
  const pullRequest = {
    ...found(7),
    body: '',
    createdAt: '2026-12-13T00:00:00Z',
    changedFiles: 1,
    mergeable: 'MERGEABLE',
    commitCount: { totalCount: 1 },
    comments: { totalCount: 0 },
    labels: { nodes: [] },
    files: { nodes: [] },
    latestReviews: { nodes: [] },
    reviewRequests: { nodes: [] },
    last: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: all.state ?? 'SUCCESS',
              contexts: { totalCount: all.total ?? contexts.length, nodes: contexts },
            },
          },
        },
      ],
    },
  }
  return {
    code: 0,
    stdout: JSON.stringify({ data: { viewer: { login: 'mara' }, repository: { pullRequest } } }),
    stderr: '',
  }
}

beforeEach(() => {
  tools.locate.mockReset()
  tools.runTool.mockReset()
  tools.locate.mockResolvedValue(GH)
})

describe('the list of pull requests', () => {
  /** GitHub's searches by what they ask for; a missing one fails. */
  const searches = (answers: { [asked: string]: object[] | undefined }) =>
    tools.runTool.mockImplementation(async (_tool, args) => {
      if (args[1] === 'user') return { code: 0, stdout: 'you\n', stderr: '' }
      const q = args.find((arg) => arg.startsWith('q='))!
      const nodes = Object.entries(answers).find(([asked]) => q.includes(asked))?.[1]
      return nodes
        ? { code: 0, stdout: JSON.stringify({ data: { search: { nodes } } }), stderr: '' }
        : { code: 1, stdout: '', stderr: 'gh: HTTP 502' }
    })

  it('still has one you reviewed, which GitHub no longer asks you to review', async () => {
    searches({
      'is:open author:@me': [found(1, { author: { login: 'you' } })],
      'review-requested:@me': [found(2)],
      'reviewed-by:@me': [found(2), found(3)],
      'is:closed author:@me': [],
    })
    const list = await listPullRequests([])
    expect(list.prs.map(({ number, mine, reviewing }) => ({ number, mine, reviewing }))).toEqual([
      { number: 3, mine: false, reviewing: false },
      { number: 2, mine: false, reviewing: true },
      { number: 1, mine: true, reviewing: false },
    ])
  })

  it('is there when only that search fails', async () => {
    searches({
      'is:open author:@me': [found(1)],
      'review-requested:@me': [],
      'is:closed author:@me': [],
    })
    expect(await listPullRequests([])).toMatchObject({ state: 'ok', prs: [{ number: 1 }] })
  })
})

describe('one pull request', () => {
  it('comes with its row, so its page needs no list that has it', async () => {
    tools.runTool.mockResolvedValue(answer([run('build', 'FAILURE')], { state: 'FAILURE' }))
    const { row } = await pullRequestDetail('o/r', 7)
    expect(row).toEqual({
      url: 'https://github.com/o/r/pull/7',
      number: 7,
      title: 'Change 7',
      repo: 'o/r',
      author: 'mara',
      state: 'open',
      updated: Date.parse('2026-12-13T00:00:07Z'),
      branch: 'fix',
      base: 'main',
      added: 3,
      removed: 1,
      review: 'approved',
      checks: 'failing',
      mine: true,
      reviewing: false,
    })
  })
})

describe('pull request detail checks', () => {
  it('counts a cancelled job as failing, as the server summary and GitHub do', async () => {
    // The server folds a cancelled check into "failing" (checkout-pull-request.ts foldChecks),
    // so the Changes foot reads "Checks failing". The host has to list that same job as
    // failing, or the foot can't name it and Fix CI never shows.
    tools.runTool.mockResolvedValue(answer([run('build', 'SUCCESS'), run('test', 'CANCELLED')]))
    const { detail } = await pullRequestDetail('o/r', 7)
    expect(detail?.checks.map(({ name, state }) => ({ name, state }))).toEqual([
      { name: 'test', state: 'failing' },
      { name: 'build', state: 'passing' },
    ])
    expect(detail?.checks[0]?.url).toBe('https://github.com/o/r/actions/runs/1/job/test')
  })

  it('says what all checks come to when there are more than one answer holds', async () => {
    const first = Array.from({ length: 100 }, (_, at) => run(`matrix-${at}`, 'SUCCESS'))
    tools.runTool.mockResolvedValue(answer(first, { state: 'FAILURE', total: 140 }))
    const { detail } = await pullRequestDetail('o/r', 7)
    expect(detail?.checks).toHaveLength(100)
    expect(detail?.checksTotal).toBe(140)
    expect(detail?.rollup).toBe('failing')
    const asked = tools.runTool.mock.calls[0]![1].find((arg) => arg.startsWith('query='))
    expect(asked).toMatch(/statusCheckRollup \{ state contexts\(first: 100\) \{ totalCount/)
  })

  it('reads every finished conclusion the way the server summary folds it', async () => {
    tools.runTool.mockResolvedValue(
      answer([
        run('ok', 'SUCCESS'),
        run('skip', 'SKIPPED'),
        run('neutral', 'NEUTRAL'),
        run('stale', 'STALE'),
        run('fail', 'FAILURE'),
        run('timeout', 'TIMED_OUT'),
        run('action', 'ACTION_REQUIRED'),
        run('startup', 'STARTUP_FAILURE'),
        run('cancel', 'CANCELLED'),
        run('queued', null, 'QUEUED'),
        { __typename: 'StatusContext', context: 'ci/error', state: 'ERROR' },
        { __typename: 'StatusContext', context: 'ci/wait', state: 'EXPECTED' },
      ]),
    )
    const { detail } = await pullRequestDetail('o/r', 7)
    const state = Object.fromEntries(detail?.checks.map((check) => [check.name, check.state]) ?? [])
    expect(state).toEqual({
      ok: 'passing',
      skip: 'skipped',
      neutral: 'skipped',
      stale: 'skipped',
      fail: 'failing',
      timeout: 'failing',
      action: 'failing',
      startup: 'failing',
      cancel: 'failing',
      queued: 'pending',
      'ci/error': 'failing',
      'ci/wait': 'pending',
    })
  })
})

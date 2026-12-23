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

const { pullRequestDetail } = await import('./github')

const GH: Tool = { file: 'gh', env: {}, shim: false }

const run = (name: string, conclusion: string | null, status = 'COMPLETED') => ({
  __typename: 'CheckRun',
  name,
  status,
  conclusion,
  detailsUrl: `https://github.com/o/r/actions/runs/1/job/${name}`,
})

/** The pull request GitHub's GraphQL API answers, with these check contexts on its last commit. */
function answer(contexts: object[], all: { state?: string; total?: number } = {}): Ran {
  const pullRequest = {
    url: 'https://github.com/o/r/pull/7',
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
    stdout: JSON.stringify({ data: { repository: { pullRequest } } }),
    stderr: '',
  }
}

beforeEach(() => {
  tools.locate.mockReset()
  tools.runTool.mockReset()
  tools.locate.mockResolvedValue(GH)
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

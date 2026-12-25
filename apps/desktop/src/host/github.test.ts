import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { GitError } from '@harness/proc/git'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tool } from './tools'

type Ran = { code: number | null; stdout: string; stderr: string }

const tools = vi.hoisted(() => ({
  locate: vi.fn<(name: string) => Promise<Tool | null>>(),
  runTool: vi.fn<(tool: Tool, args: string[], options?: object) => Promise<Ran>>(),
  startTool: vi.fn(),
  stopTool: vi.fn(),
}))

/** What git says of a folder's remotes, by folder: `name` to address. */
const remotes = vi.hoisted(() => new Map<string, { [name: string]: string }>())
/** The folders git was started in, in that order, and the most of them at once. */
const git = vi.hoisted(() => ({ ran: [] as string[], now: 0, most: 0, fails: false }))

vi.mock('./tools', () => tools)
vi.mock('@harness/proc/git', async (actual) => ({
  ...(await actual<typeof import('@harness/proc/git')>()),
  runGit: async (_args: string[], { cwd }: { cwd: string }) => {
    git.ran.push(cwd)
    git.now += 1
    git.most = Math.max(git.most, git.now)
    await new Promise((resolve) => setTimeout(resolve))
    git.now -= 1
    if (git.fails) throw new GitError('git config took too long', null, '', '', true)
    const found = Object.entries(remotes.get(cwd) ?? {})
    if (found.length === 0) throw new GitError('git config failed', 1)
    return { stdout: found.map(([name, url]) => `remote.${name}.url\n${url}\u0000`).join('') }
  },
}))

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
function answer(
  contexts: object[],
  all: {
    state?: string
    total?: number
    latestOpinionatedReviews?: object[]
    latestReviews?: object[]
    reviewRequests?: object[]
    reviewDecision?: string
  } = {},
): Ran {
  const pullRequest = {
    ...found(7, all.reviewDecision !== undefined ? { reviewDecision: all.reviewDecision } : {}),
    body: '',
    createdAt: '2026-12-13T00:00:00Z',
    changedFiles: 1,
    mergeable: 'MERGEABLE',
    commitCount: { totalCount: 1 },
    comments: { totalCount: 0 },
    labels: { nodes: [] },
    files: { nodes: [] },
    latestOpinionatedReviews: { nodes: all.latestOpinionatedReviews ?? [] },
    latestReviews: { nodes: all.latestReviews ?? [] },
    reviewRequests: { nodes: all.reviewRequests ?? [] },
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
  remotes.clear()
  Object.assign(git, { ran: [], now: 0, most: 0, fails: false })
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

  it('has the rest when GitHub keeps some back, as an organization with its own sign-in does', async () => {
    // gh prints what it got and exits with 1 when any part of a query was refused (2.83.2).
    const partly = (nodes: (object | null)[]): Ran => ({
      code: 1,
      stdout: JSON.stringify({
        data: { search: { nodes } },
        errors: [{ type: 'FORBIDDEN', message: 'Resource protected by organization SAML.' }],
      }),
      stderr: 'gh: Resource protected by organization SAML.',
    })
    tools.runTool.mockImplementation(async (_tool, args) =>
      args[1] === 'user'
        ? { code: 0, stdout: 'you\n', stderr: '' }
        : partly(args.some((arg) => arg.includes('is:open author:@me')) ? [null, found(1)] : []),
    )
    expect(await listPullRequests([])).toMatchObject({ state: 'ok', prs: [{ number: 1 }] })
  })

  it('never gives the account for the reason when gh was cut off', async () => {
    tools.runTool.mockResolvedValue({ code: null, stdout: 'you\n', stderr: 'a warning\n' })
    const error = 'GitHub didn’t answer.'
    expect(await listPullRequests([])).toEqual({ state: 'failed', prs: [], error })
    // Nor what it had printed by then, where a search was cut off.
    tools.runTool.mockImplementation(async (_tool, args) =>
      args[1] === 'user'
        ? { code: 0, stdout: 'you\n', stderr: '' }
        : { code: null, stdout: '', stderr: 'a warning\n' },
    )
    expect(await listPullRequests([])).toMatchObject({ state: 'failed', error })
  })

  it('says why when GitHub refused all of it', async () => {
    tools.runTool.mockImplementation(async (_tool, args) =>
      args[1] === 'user'
        ? { code: 0, stdout: 'you\n', stderr: '' }
        : {
            code: 1,
            stdout: JSON.stringify({
              data: null,
              errors: [{ message: 'API rate limit exceeded' }],
            }),
            stderr: 'gh: API rate limit exceeded',
          },
    )
    expect(await listPullRequests([])).toMatchObject({
      state: 'failed',
      error: 'API rate limit exceeded',
    })
  })

  describe('says where each is opened here', () => {
    /** The folder each of these comes with, in a list of all of them. */
    const placed = async (nodes: object[], parents: { [fork: string]: string } = {}) => {
      const asked: string[] = []
      tools.runTool.mockImplementation(async (_tool, args) => {
        if (args[1] === 'user') return { code: 0, stdout: 'you\n', stderr: '' }
        const query = args.find((arg) => arg.startsWith('query='))!
        if (query.includes('parent')) {
          const value = (key: string) =>
            args.find((arg) => arg.startsWith(`${key}=`))?.slice(key.length + 1)
          const data: { [alias: string]: object | null } = {}
          for (let at = 0; value(`o${at}`) !== undefined; at += 1) {
            const repo = `${value(`o${at}`)}/${value(`n${at}`)}`
            asked.push(repo)
            data[`r${at}`] = {
              parent: parents[repo] ? { nameWithOwner: parents[repo] } : null,
            }
          }
          return { code: 0, stdout: JSON.stringify({ data }), stderr: '' }
        }
        const all = args.some((arg) => arg.includes('is:open author:@me')) ? nodes : []
        return { code: 0, stdout: JSON.stringify({ data: { search: { nodes: all } } }), stderr: '' }
      })
      const { prs } = await listPullRequests([...remotes.keys()])
      return { asked, folders: prs.map((pr) => pr.folder) }
    }
    const org = (over: object = {}) =>
      found(1, {
        url: 'https://github.com/Org/Project/pull/1',
        repository: { nameWithOwner: 'Org/Project' },
        ...over,
      })

    it('by its repository, as origin before any other remote', async () => {
      remotes.set('fork', {
        origin: 'https://github.com/you/project.git',
        upstream: 'git@github.com:org/project.git',
      })
      expect((await placed([org()])).folders).toEqual(['fork'])
      remotes.set('own', { origin: 'https://github.com/org/project' })
      expect(await placed([org()])).toEqual({ asked: [], folders: ['own'] })
    })

    it('by the fork it comes from', async () => {
      remotes.set('fork', { origin: 'https://github.com/you/project-one.git' })
      const mine = org({ headRepository: { nameWithOwner: 'You/Project-One' } })
      expect(await placed([mine])).toEqual({ asked: [], folders: ['fork'] })
    })

    it('by a fork of its repository, asked of GitHub once', async () => {
      remotes.set('other', { origin: 'https://github.com/you/other.git' })
      remotes.set('fork', { origin: 'https://github.com/you/project-two.git' })
      const parents = { 'you/project-two': 'Org/Project' }
      const theirs = org({ headRepository: { nameWithOwner: 'mara/project' } })
      expect(await placed([theirs], parents)).toEqual({
        asked: ['you/other', 'you/project-two'],
        folders: ['fork'],
      })
      expect(await placed([theirs], parents)).toEqual({ asked: [], folders: ['fork'] })
    })

    it('also in the last of many projects, reading a few of them at a time', async () => {
      for (let at = 0; at < 90; at += 1)
        remotes.set(`project-${at}`, { origin: `https://github.com/you/thing-${at}` })
      remotes.set('newest', { origin: 'https://github.com/org/project' })
      expect((await placed([org()])).folders).toEqual(['newest'])
      expect(git.ran).toHaveLength(91)
      expect(git.most).toBeLessThanOrEqual(8)
    })

    it('by a fork in the last of many projects', async () => {
      for (let at = 0; at < 90; at += 1)
        remotes.set(`one-${at}`, { origin: `https://github.com/you/own-${at}` })
      remotes.set('newest', { origin: 'https://github.com/you/late-fork' })
      const { asked, folders } = await placed([org()], { 'you/late-fork': 'Org/Project' })
      expect(folders).toEqual(['newest'])
      expect(asked).toHaveLength(91)
    })

    it('from what git said before, until its settings in that folder change', async () => {
      const folder = await mkdtemp(path.join(tmpdir(), 'places-'))
      const settings = path.join(folder, '.git', 'config')
      await mkdir(path.dirname(settings))
      /** The settings are written at this second. */
      const write = async (at: number, origin?: string) => {
        remotes.set(folder, origin ? { origin } : {})
        await writeFile(settings, '')
        await utimes(settings, at, at)
      }
      try {
        // A read that failed is no answer.
        await write(1, 'https://github.com/org/project')
        git.fails = true
        expect((await placed([org()])).folders).toEqual([undefined])
        git.fails = false
        await write(1)
        for (const _again of [1, 2]) expect((await placed([org()])).folders).toEqual([undefined])
        expect(git.ran).toHaveLength(2)
        // Published meanwhile.
        await write(2, 'https://github.com/org/project')
        for (const _again of [1, 2]) expect((await placed([org()])).folders).toEqual([folder])
        expect(git.ran).toHaveLength(3)
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
    })

    it('not at all when no folder has to do with it', async () => {
      remotes.set('elsewhere', { origin: 'https://gitlab.com/org/project.git' })
      expect(await placed([org()])).toEqual({ asked: [], folders: [undefined] })
    })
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

  it('is there without the part GitHub keeps back', async () => {
    tools.runTool.mockResolvedValue({
      ...answer([run('build', 'SUCCESS')]),
      code: 1,
      stderr: 'gh: Your token has not been granted the required scopes',
    })
    expect(await pullRequestDetail('o/r', 7)).toMatchObject({
      row: { number: 7 },
      detail: { rollup: 'passing' },
    })
  })

  it('says why when GitHub gives nothing of it', async () => {
    tools.runTool.mockResolvedValue({
      code: 1,
      stdout: JSON.stringify({ data: { viewer: { login: 'mara' }, repository: null } }),
      stderr: "gh: Could not resolve to a Repository with the name 'o/r'.",
    })
    expect(await pullRequestDetail('o/r', 7)).toEqual({
      error: "Could not resolve to a Repository with the name 'o/r'.",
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

describe('pull request detail reviews', () => {
  it('keeps an opinionated review when the same reviewer later replies with a comment', async () => {
    tools.runTool.mockResolvedValue(
      answer([], {
        reviewDecision: 'CHANGES_REQUESTED',
        latestOpinionatedReviews: [
          {
            state: 'CHANGES_REQUESTED',
            author: { login: 'alex', avatarUrl: 'https://avatars.githubusercontent.com/u/1' },
          },
          { state: 'APPROVED', author: { login: 'sam' } },
          { state: 'DISMISSED', author: { login: 'pat' } },
        ],
        latestReviews: [
          { state: 'COMMENTED', author: { login: 'Alex' } },
          { state: 'COMMENTED', author: { login: 'sam' } },
          { state: 'COMMENTED', author: { login: 'pat' } },
          { state: 'COMMENTED', author: { login: 'lee' } },
        ],
        reviewRequests: [
          { requestedReviewer: { __typename: 'User', login: 'alex' } },
          { requestedReviewer: { __typename: 'User', login: 'morgan' } },
          { requestedReviewer: { __typename: 'Team', name: 'core' } },
        ],
      }),
    )

    const { detail, row } = await pullRequestDetail('o/r', 7)
    const asked = tools.runTool.mock.calls[0]![1].find((arg) => arg.startsWith('query='))
    expect(asked).toContain('latestOpinionatedReviews(first: 20)')
    expect(row?.review).toBe('changes')
    expect(detail?.reviews).toEqual([
      { who: 'alex', state: 'changes', avatar: 'https://avatars.githubusercontent.com/u/1' },
      { who: 'sam', state: 'approved' },
      { who: 'pat', state: 'dismissed' },
      { who: 'lee', state: 'commented' },
      { who: 'morgan', state: 'requested' },
      { who: 'core', state: 'requested' },
    ])
  })

  it('still reads latestReviews when latestOpinionatedReviews is empty', async () => {
    tools.runTool.mockResolvedValue(
      answer([], {
        reviewDecision: '',
        latestOpinionatedReviews: [],
        latestReviews: [{ state: 'COMMENTED', author: { login: 'ana' } }],
      }),
    )

    const { detail } = await pullRequestDetail('o/r', 7)
    expect(detail?.reviews).toEqual([{ who: 'ana', state: 'commented' }])
  })
})

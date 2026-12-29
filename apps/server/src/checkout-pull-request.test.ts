import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PullRequestAccount } from '@harness/contracts'
import {
  CheckoutPullRequests,
  foldChecks,
  readCheckoutGit,
  runGit,
  type GitRunner,
} from './checkout-pull-request.js'
import { GhError, type GhRunner } from './pull-requests.js'

const temporary: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  // git on Windows can hold a handle in the folder for a moment after it exits.
  await Promise.all(
    temporary
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 5 })),
  )
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' })
}

async function folder(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'harness-checkout-pr-'))
  temporary.push(root)
  // Never discover a repository above the temporary folder.
  vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(root))
  return root
}

async function repository(): Promise<string> {
  const root = await folder()
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  git(root, 'config', 'commit.gpgsign', 'false')
  return root
}

function commit(root: string, message: string): void {
  git(root, 'commit', '-q', '--allow-empty', '-m', message)
}

describe('reading a checkout with git', () => {
  it('reports a folder outside git, an unborn branch and a detached HEAD', async () => {
    expect(await readCheckoutGit(await folder(), runGit)).toEqual({ reason: 'not_git' })

    const root = await repository()
    expect(await readCheckoutGit(root, runGit)).toEqual({
      reason: 'no_branch',
      branch: 'main',
      headOid: null,
    })

    commit(root, 'first')
    git(root, 'checkout', '-q', '--detach')
    expect(await readCheckoutGit(root, runGit)).toEqual({ reason: 'detached' })
  })

  it('needs a GitHub origin', async () => {
    const root = await repository()
    commit(root, 'first')
    expect(await readCheckoutGit(root, runGit)).toEqual({
      reason: 'no_remote',
      branch: 'main',
      headOid: git(root, 'rev-parse', 'HEAD').trim(),
    })

    git(root, 'remote', 'add', 'origin', 'https://gitlab.com/team/project.git')
    expect(await readCheckoutGit(root, runGit)).toEqual({
      reason: 'no_remote',
      branch: 'main',
      headOid: git(root, 'rev-parse', 'HEAD').trim(),
    })

    // Another host's branch can still be pushed, so its tracking comes along.
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(root, 'branch', '-q', '--set-upstream-to=origin/main')
    commit(root, 'local')
    expect(await readCheckoutGit(root, runGit)).toEqual({
      headOid: git(root, 'rev-parse', 'HEAD').trim(),
      reason: 'no_remote',
      branch: 'main',
      upstream: 'origin/main',
      ahead: 1,
    })
  })

  it('reads the branch, its upstream, how far ahead it is and the default branch', async () => {
    const root = await repository()
    git(root, 'remote', 'add', 'origin', 'git@github.com:Leonxlnx/personalharness.git')
    commit(root, 'first')
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git(root, 'switch', '-q', '-c', 'feature/pr-chip')
    commit(root, 'pushed')
    git(root, 'update-ref', 'refs/remotes/origin/feature/pr-chip', 'HEAD')
    git(root, 'branch', '-q', '--set-upstream-to=origin/feature/pr-chip')
    commit(root, 'local one')
    commit(root, 'local two')

    expect(await readCheckoutGit(root, runGit)).toEqual({
      headOid: git(root, 'rev-parse', 'HEAD').trim(),
      branch: 'feature/pr-chip',
      repository: 'Leonxlnx/personalharness',
      defaultBranch: 'main',
      upstream: 'origin/feature/pr-chip',
      ahead: 2,
    })

    git(root, 'switch', '-q', '-c', 'never-pushed')
    expect(await readCheckoutGit(root, runGit)).toEqual({
      headOid: git(root, 'rev-parse', 'HEAD').trim(),
      branch: 'never-pushed',
      repository: 'Leonxlnx/personalharness',
      defaultBranch: 'main',
    })
  })

  it('treats an upstream deleted on the remote as no upstream', async () => {
    const root = await repository()
    git(root, 'remote', 'add', 'origin', 'https://github.com/Leonxlnx/tastecode.git')
    commit(root, 'first')
    git(root, 'switch', '-q', '-c', 'merged-feature')
    git(root, 'config', 'branch.merged-feature.remote', 'origin')
    git(root, 'config', 'branch.merged-feature.merge', 'refs/heads/merged-feature')

    expect(await readCheckoutGit(root, runGit)).toEqual({
      headOid: git(root, 'rev-parse', 'HEAD').trim(),
      branch: 'merged-feature',
      repository: 'Leonxlnx/tastecode',
    })
  })
  // Every step spawns git, which takes a while on a busy Windows machine.
}, 120_000)

describe('the default branch of a repository that was never cloned', () => {
  const noGh: GhRunner = async () => {
    throw new Error('gh must not run')
  }

  /** `git init` + `git remote add` + `git push -u`: git writes no origin/HEAD then. */
  async function pushedWithoutClone(): Promise<string> {
    const remote = await folder()
    git(remote, 'init', '-q', '--bare', '-b', 'dev')
    const root = await repository()
    git(root, 'switch', '-q', '-c', 'dev')
    commit(root, 'first')
    git(root, 'remote', 'add', 'origin', remote)
    git(root, 'push', '-q', '-u', 'origin', 'dev')
    return root
  }

  it('asks the remote once when origin/HEAD is missing', async () => {
    const root = await pushedWithoutClone()
    expect(await readCheckoutGit(root, runGit)).not.toHaveProperty('defaultBranch')
    const calls: string[][] = []
    const counted: GitRunner = (cwd, args) => {
      calls.push(args)
      return runGit(cwd, args)
    }
    const lookups = new CheckoutPullRequests({
      run: noGh,
      account: async () => signedIn,
      git: counted,
      now: () => 1_000,
    })
    expect(await lookups.forCheckout(root)).toMatchObject({ branch: 'dev', defaultBranch: 'dev' })
    expect(await lookups.forCheckout(root)).toMatchObject({ defaultBranch: 'dev' })
    expect(calls.filter((args) => args.includes('ls-remote'))).toHaveLength(1)
  })

  it('asks GitHub when the remote does not say', async () => {
    const run = vi.fn<GhRunner>(async (args) =>
      args[0] === 'repo' ? JSON.stringify({ defaultBranchRef: { name: 'stable' } }) : '[]',
    )
    const lookups = new CheckoutPullRequests({
      run,
      account: async () => signedIn,
      git: fakeGit('stable', { defaultBranch: null }),
      now: () => 1_000,
    })
    expect(await lookups.forCheckout('/p')).toMatchObject({ defaultBranch: 'stable' })
    const asked = () => run.mock.calls.map(([args]) => args.at(-1))
    expect(asked()).toEqual(['defaultBranchRef', 'isFork,parent'])
    // A pull request from the default branch into itself is refused before gh is asked.
    await expect(lookups.create('/p', { title: 't', body: '', draft: false })).rejects.toThrow(
      'A pull request needs a branch other than stable.',
    )
    expect(asked()).toHaveLength(2)
  })

  it('asks nobody when git knows it from the clone', async () => {
    const calls: string[][] = []
    const known = fakeGit()
    const lookups = new CheckoutPullRequests({
      run: async () => '[]',
      account: async () => signedIn,
      git: (cwd, args) => {
        calls.push(args)
        return known(cwd, args)
      },
      now: () => 1_000,
    })
    expect(await lookups.forCheckout('/p')).toMatchObject({ defaultBranch: 'main' })
    expect(calls.some((args) => args.includes('ls-remote'))).toBe(false)
  })
}, 120_000)

describe('folding status checks', () => {
  it('reads like the status icon on GitHub', () => {
    const run = (conclusion: string | null, status = 'COMPLETED') => ({
      __typename: 'CheckRun' as const,
      status,
      conclusion,
    })
    expect(foldChecks(undefined)).toBe('none')
    expect(foldChecks([])).toBe('none')
    expect(foldChecks([run('SUCCESS'), run('SKIPPED'), run('NEUTRAL')])).toBe('passing')
    expect(foldChecks([run('SUCCESS'), run(null, 'IN_PROGRESS')])).toBe('pending')
    expect(foldChecks([run(null, 'QUEUED'), run('FAILURE')])).toBe('failing')
    expect(foldChecks([run('SUCCESS'), run('CANCELLED')])).toBe('failing')
    expect(foldChecks([{ __typename: 'StatusContext', state: 'PENDING' }])).toBe('pending')
  })
})

/** The commit GitHub has at the end of a pull request's branch. */
const PUSHED = 'c'.repeat(40)

/** What `gh pr list --json …` printed for a real pull request (captured 2026-10-17). */
function listed(overrides: Record<string, unknown> = {}) {
  return {
    baseRefName: 'nightly',
    headRefName: 'feature/pr-chip',
    headRefOid: PUSHED,
    headRepositoryOwner: { id: 'MDQ6VXNlcjE=', login: 'Leonxlnx' },
    isCrossRepository: false,
    isDraft: false,
    number: 1676,
    reviewDecision: '',
    state: 'OPEN',
    statusCheckRollup: [],
    title: 'feat(web): glide the transcript end into view while a turn streams',
    url: 'https://github.com/Leonxlnx/tastecode/pull/1676',
    ...overrides,
  }
}

function fakeGit(
  branch = 'feature/pr-chip',
  options: {
    upstream?: string | null
    defaultBranch?: string | null
    /** The branch's own settings, and remotes besides origin. */
    settings?: { [key: string]: string }
    /** Commits here that GitHub does not have; null: it has some this checkout lacks. */
    unpushed?: number | null
  } = {},
): GitRunner {
  const upstream = options.upstream === undefined ? `origin/${branch}` : options.upstream
  const defaultBranch = options.defaultBranch === undefined ? 'main' : options.defaultBranch
  return async (_cwd, args) => {
    if (args[0] === 'symbolic-ref') return { code: 0, stdout: `refs/heads/${branch}\n` }
    if (args[0] === 'config') {
      const settings = {
        'remote.origin.url': 'https://github.com/Leonxlnx/personalharness.git',
        ...options.settings,
      }
      const entries = Object.entries(settings).map(([key, value]) => `${key}\n${value}\u0000`)
      return { code: 0, stdout: entries.join('') }
    }
    if (args[0] === 'rev-list')
      return options.unpushed === null || args[2] !== `${PUSHED}..HEAD`
        ? { code: 128, stdout: '' }
        : { code: 0, stdout: `${options.unpushed ?? 0}\n` }
    return {
      code: 0,
      stdout:
        `refs/heads/${branch}\u0000${upstream ?? ''}\u0000${upstream ? 'ahead 1' : ''}\u0000\n` +
        (defaultBranch
          ? `refs/remotes/origin/HEAD\u0000\u0000\u0000refs/remotes/origin/${defaultBranch}\n`
          : ''),
    }
  }
}

const NO_FORK = JSON.stringify({ isFork: false, parent: null })

const signedIn: PullRequestAccount = { available: true, authenticated: true, login: 'Leonxlnx' }

function service(
  output: unknown[] | (() => Promise<string>),
  options: { branch?: string; account?: PullRequestAccount; now?: () => number } = {},
) {
  const answer = typeof output === 'function' ? output : async () => JSON.stringify(output)
  const run = vi.fn<GhRunner>(answer)
  const account = vi.fn(async () => options.account ?? signedIn)
  const lookups = new CheckoutPullRequests({
    // Whether origin is a fork is asked beside the lookup and has tests of its own.
    run: (args, how) => (args[0] === 'repo' ? Promise.resolve(NO_FORK) : run(args, how)),
    account,
    git: fakeGit(options.branch),
    now: options.now ?? (() => 1_000),
  })
  return { lookups, run, account }
}

describe('the pull request for a checkout', () => {
  it('reports the branch without a pull request', async () => {
    const { lookups, run } = service([])
    expect(await lookups.forCheckout('/work/project')).toEqual({
      available: true,
      branch: 'feature/pr-chip',
      repository: 'Leonxlnx/personalharness',
      defaultBranch: 'main',
      upstream: 'origin/feature/pr-chip',
      ahead: 1,
      fetchedAt: 1_000,
    })
    expect(run).toHaveBeenCalledWith(
      [
        'pr',
        'list',
        '--repo',
        'Leonxlnx/personalharness',
        '--head',
        'feature/pr-chip',
        '--state',
        'all',
        '--limit',
        '30',
        '--json',
        'number,title,url,state,isDraft,reviewDecision,statusCheckRollup,headRefName,baseRefName,isCrossRepository,headRefOid,headRepositoryOwner',
      ],
      { timeoutMs: 30_000 },
    )
  })

  it('names an open draft with its review and checks under its current repository', async () => {
    const { lookups } = service([
      listed({
        isDraft: true,
        reviewDecision: 'REVIEW_REQUIRED',
        statusCheckRollup: [{ __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: '' }],
      }),
    ])
    expect((await lookups.forCheckout('/work/project')).pullRequest).toEqual({
      repository: 'Leonxlnx/tastecode',
      number: 1676,
      title: 'feat(web): glide the transcript end into view while a turn streams',
      url: 'https://github.com/Leonxlnx/tastecode/pull/1676',
      state: 'OPEN',
      isDraft: true,
      reviewDecision: 'REVIEW_REQUIRED',
      checks: 'pending',
      headRefName: 'feature/pr-chip',
      baseRefName: 'nightly',
    })
  })

  it('prefers an open pull request and otherwise shows the newest merged or closed one', async () => {
    const closed = listed({ number: 12, state: 'CLOSED' })
    const open = listed({ number: 9, state: 'OPEN' })
    expect((await service([closed, open]).lookups.forCheckout('/p')).pullRequest?.number).toBe(9)
    const merged = listed({ number: 14, state: 'MERGED', reviewDecision: 'APPROVED' })
    expect((await service([merged, closed]).lookups.forCheckout('/p')).pullRequest).toMatchObject({
      number: 14,
      state: 'MERGED',
      reviewDecision: 'APPROVED',
      checks: 'none',
    })
  })

  it("ignores a fork's pull request from a branch of the same name", async () => {
    // Captured: `gh pr list --head main` on Leonxlnx/tastecode lists a fork's #1237.
    const fork = listed({ number: 1237, state: 'OPEN', isCrossRepository: true })
    const own = listed({ number: 7, state: 'MERGED' })
    expect((await service([fork, own]).lookups.forCheckout('/p')).pullRequest?.number).toBe(7)
    expect((await service([fork]).lookups.forCheckout('/p')).pullRequest).toBeUndefined()
  })

  describe("once a fork's pull request is checked out", () => {
    const fork = (overrides: Record<string, unknown> = {}) =>
      listed({
        number: 41,
        headRefName: 'fix',
        isCrossRepository: true,
        headRepositoryOwner: { id: 'MDQ6VXNlcjI=', login: 'Mara' },
        ...overrides,
      })
    const checkedOut = (
      output: unknown,
      options: Parameters<typeof fakeGit>[1] & { branch?: string },
    ) => {
      const run = vi.fn<GhRunner>(async () => JSON.stringify(output))
      const lookups = new CheckoutPullRequests({
        run,
        account: async () => signedIn,
        git: fakeGit(options.branch ?? 'fix', { upstream: null, ...options }),
        now: () => 1_000,
      })
      return { lookups, run }
    }
    const address = {
      'branch.fix.remote': 'https://github.com/mara/personalharness.git',
      'branch.fix.pushremote': 'https://github.com/mara/personalharness.git',
      'branch.fix.merge': 'refs/heads/fix',
    }

    it('is that pull request, with what it lacks counted against its branch', async () => {
      const others = fork({ number: 40, headRepositoryOwner: { login: 'someone' } })
      const { lookups, run } = checkedOut([others, fork()], { settings: address, unpushed: 2 })
      expect(await lookups.forCheckout('/p')).toMatchObject({
        available: true,
        branch: 'fix',
        repository: 'Leonxlnx/personalharness',
        upstream: 'mara:fix',
        ahead: 2,
        pullRequest: { number: 41, headRefName: 'fix' },
      })
      expect(run.mock.calls[0]?.[0]).toEqual(expect.arrayContaining(['--head', 'fix']))
    })

    it('finds it from a branch gh named after its owner, and beside a remote of its own', async () => {
      const main = fork({ headRefName: 'main' })
      const named = checkedOut([main], {
        branch: 'mara/main',
        settings: {
          'branch.mara/main.remote': address['branch.fix.remote'],
          'branch.mara/main.merge': 'refs/heads/main',
        },
      })
      expect(await named.lookups.forCheckout('/p')).toMatchObject({
        upstream: 'mara:main',
        pullRequest: { number: 41 },
      })
      const remote = checkedOut([fork()], {
        upstream: 'mara/fix',
        settings: {
          'remote.mara.url': 'git@github.com:mara/personalharness.git',
          'branch.fix.remote': 'mara',
          'branch.fix.merge': 'refs/heads/fix',
        },
      })
      expect(await remote.lookups.forCheckout('/p')).toMatchObject({
        upstream: 'mara/fix',
        ahead: 1,
        pullRequest: { number: 41 },
      })
    })

    it('reads one only its author can push to by its number', async () => {
      const { lookups, run } = checkedOut(fork(), {
        settings: {
          'branch.fix.remote': 'origin',
          'branch.fix.pushremote': 'origin',
          'branch.fix.merge': 'refs/pull/41/head',
        },
        unpushed: 1,
      })
      expect(await lookups.forCheckout('/p')).toMatchObject({
        upstream: 'pull request #41',
        ahead: 1,
        pullRequest: { number: 41 },
      })
      expect(run.mock.calls[0]?.[0].slice(0, 3)).toEqual(['pr', 'view', '41'])
    })

    it('says nothing about commits it cannot count, and keeps where it goes without GitHub', async () => {
      const behind = checkedOut([fork()], { settings: address, unpushed: null })
      const known = await behind.lookups.forCheckout('/p')
      expect(known.upstream).toBe('mara:fix')
      expect(known).not.toHaveProperty('ahead')
      const broken = checkedOut('nonsense', { settings: address })
      expect(await broken.lookups.forCheckout('/p')).toMatchObject({
        available: false,
        reason: 'failed',
        upstream: 'mara:fix',
      })
    })
  })

  it('never looks up the default branch', async () => {
    const { lookups, run } = service([listed()], { branch: 'main' })
    expect(await lookups.forCheckout('/p')).toMatchObject({ available: true, branch: 'main' })
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    ['gh_missing', { available: false, authenticated: false }],
    ['signed_out', { available: true, authenticated: false }],
    ['failed', signedIn],
  ] as const)('says %s when gh cannot answer', async (reason, account) => {
    const { lookups, account: readAccount } = service(
      async () => {
        throw new Error('gh failed')
      },
      { account },
    )
    // What git knows still comes back, so a push stays possible.
    expect(await lookups.forCheckout('/p')).toEqual({
      available: false,
      reason,
      branch: 'feature/pr-chip',
      repository: 'Leonxlnx/personalharness',
      defaultBranch: 'main',
      upstream: 'origin/feature/pr-chip',
      ahead: 1,
      fetchedAt: 1_000,
    })
    expect(readAccount).toHaveBeenCalledWith(true)
  })

  it('treats unreadable gh output as a failed lookup', async () => {
    const { lookups } = service(async () => 'not json')
    expect(await lookups.forCheckout('/p')).toMatchObject({ available: false, reason: 'failed' })
  })

  it('passes a git answer through without asking GitHub', async () => {
    const run = vi.fn<GhRunner>()
    const lookups = new CheckoutPullRequests({
      run,
      account: async () => signedIn,
      git: async () => ({ code: 1, stdout: '' }),
      now: () => 5,
    })
    expect(await lookups.forCheckout('/p')).toEqual({
      available: false,
      reason: 'detached',
      fetchedAt: 5,
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('caches a lookup for a minute and shares one that is running', async () => {
    let now = 1_000
    const { lookups, run } = service([listed()], { now: () => now })
    await Promise.all([lookups.forCheckout('/a'), lookups.forCheckout('/b')])
    expect(run).toHaveBeenCalledTimes(1)

    now += 59_000
    expect((await lookups.forCheckout('/a')).fetchedAt).toBe(1_000)
    expect(run).toHaveBeenCalledTimes(1)

    await lookups.forCheckout('/a', true)
    expect(run).toHaveBeenCalledTimes(2)

    now += 61_000
    await lookups.forCheckout('/a')
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('tries a failed lookup again after 15 seconds, a missing gh only after a minute', async () => {
    let now = 1_000
    const failing = service(
      async () => {
        throw new Error('GitHub did not respond in time')
      },
      { now: () => now },
    )
    const missing = service(
      async () => {
        throw new Error('spawn gh ENOENT')
      },
      { now: () => now, account: { available: false, authenticated: false } },
    )
    await failing.lookups.forCheckout('/a')
    await missing.lookups.forCheckout('/a')

    now += 14_000
    await failing.lookups.forCheckout('/a')
    expect(failing.run).toHaveBeenCalledTimes(1)
    now += 2_000
    await failing.lookups.forCheckout('/a')
    await missing.lookups.forCheckout('/a')
    expect(failing.run).toHaveBeenCalledTimes(2)
    expect(missing.run).toHaveBeenCalledTimes(1)
  })

  it('looks again after a turn in that checkout or an action in that repository', async () => {
    const { lookups, run } = service([listed()])
    await lookups.forCheckout('/a')
    lookups.invalidateCheckout('/elsewhere')
    await lookups.forCheckout('/a')
    expect(run).toHaveBeenCalledTimes(1)

    lookups.invalidateCheckout('/a')
    await lookups.forCheckout('/a')
    expect(run).toHaveBeenCalledTimes(2)

    lookups.invalidateRepository('leonxlnx/PERSONALHARNESS')
    await lookups.forCheckout('/a')
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('does not cache a lookup that was running when its checkout changed', async () => {
    let finish!: (output: string) => void
    const outputs = [
      new Promise<string>((resolve) => (finish = resolve)),
      Promise.resolve(JSON.stringify([listed({ number: 2 })])),
    ]
    const { lookups, run } = service(() => outputs.shift()!)
    const stale = lookups.forCheckout('/a')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    lookups.invalidateCheckout('/a')
    finish(JSON.stringify([listed({ number: 1 })]))
    expect((await stale).pullRequest?.number).toBe(1)

    expect((await lookups.forCheckout('/a')).pullRequest?.number).toBe(2)
    expect(run).toHaveBeenCalledTimes(2)
  })
})

describe('a checkout whose origin is a fork', () => {
  /** What `gh repo view` printed for a public fork (captured 2026-12-23), under other names. */
  const FORK = JSON.stringify({
    isFork: true,
    parent: {
      id: 'MDEwOlJlcG9zaXRvcnkx',
      name: 'project',
      owner: { id: 'MDEyOk9yZw==', login: 'org' },
    },
  })
  const mine = (overrides: Record<string, unknown> = {}) =>
    listed({
      number: 70,
      isCrossRepository: true,
      url: 'https://github.com/org/project/pull/70',
      ...overrides,
    })
  /** gh, with the pull requests of each repository; `origin` is Leonxlnx/personalharness. */
  function github(
    answers: { upstream?: unknown[]; origin?: unknown[]; fork?: () => string } = {},
    options: Parameters<typeof fakeGit>[1] & { branch?: string } = {},
  ) {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'repo' && args[2] === 'org/project')
        return JSON.stringify({ defaultBranchRef: { name: 'develop' } })
      if (args[0] === 'repo') return (answers.fork ?? (() => FORK))()
      if (args[1] === 'create') return 'https://github.com/org/project/pull/71\n'
      return JSON.stringify((args[3] === 'org/project' ? answers.upstream : answers.origin) ?? [])
    })
    const lookups = new CheckoutPullRequests({
      run,
      account: async () => signedIn,
      git: fakeGit(options.branch, options),
      now: () => 1_000,
    })
    return { lookups, run }
  }
  const request = { title: 't', body: '', draft: false }

  it("finds the branch's pull request in the original, and nobody else's of that name", async () => {
    const stranger = mine({ number: 69, headRepositoryOwner: { login: 'someone' } })
    const { lookups } = github({ upstream: [stranger, mine()] })
    expect(await lookups.forCheckout('/p')).toMatchObject({
      repository: 'Leonxlnx/personalharness',
      defaultBranch: 'main',
      target: { repository: 'org/project', defaultBranch: 'develop' },
      pullRequest: { repository: 'org/project', number: 70 },
    })
  })

  it('takes an open one inside the fork over a closed one in the original', async () => {
    const closed = mine({ state: 'CLOSED' })
    const inside = listed({ number: 3 })
    const both = github({ upstream: [closed], origin: [inside] })
    expect((await both.lookups.forCheckout('/p')).pullRequest?.number).toBe(3)
    const open = github({ upstream: [mine()], origin: [inside] })
    expect((await open.lookups.forCheckout('/p')).pullRequest?.number).toBe(70)
  })

  it('opens new ones in the original, from the fork, into its default branch', async () => {
    const { lookups, run } = github()
    expect(await lookups.create('/p', { ...request, repository: 'Org/Project' })).toMatchObject({
      repository: 'org/project',
      number: 71,
    })
    const create = run.mock.calls.find(([args]) => args[1] === 'create')?.[0]
    expect(create).toEqual(
      expect.arrayContaining([
        '--repo=org/project',
        '--head=Leonxlnx:feature/pr-chip',
        '--base=develop',
      ]),
    )
  })

  it('opens none anywhere the user was not told of', async () => {
    const opened = (run: GhRunner) =>
      vi.mocked(run).mock.calls.some(([args]) => args[1] === 'create')
    // The form was drawn before GitHub said that it is a fork: it named no other repository.
    const fork = github()
    await expect(fork.lookups.create('/p', { ...request, base: 'main' })).rejects.toThrow(
      'This pull request would go to org/project, not to Leonxlnx/personalharness. Nothing was opened.',
    )
    expect(opened(fork.run)).toBe(false)
    // What the form shows next has it.
    expect(await fork.lookups.forCheckout('/p', true)).toMatchObject({
      target: { repository: 'org/project', defaultBranch: 'develop' },
    })
    // Nor the other way round.
    const own = github({ fork: () => NO_FORK })
    await expect(
      own.lookups.create('/p', { ...request, repository: 'org/project' }),
    ).rejects.toThrow('would go to Leonxlnx/personalharness, not to org/project')
    expect(opened(own.run)).toBe(false)
  })

  it('opens none while GitHub does not say whether it is one', async () => {
    const { lookups, run } = github({
      fork: () => {
        throw new Error('HTTP 502')
      },
    })
    await expect(lookups.create('/p', request)).rejects.toThrow('HTTP 502')
    expect(run.mock.calls.some(([args]) => args[1] === 'create')).toBe(false)
    // The lookup still shows what origin has.
    expect(await lookups.forCheckout('/p')).toMatchObject({ available: true })
  })

  it('knows where Ship goes from the default branch, without waiting for it', async () => {
    const { lookups } = github({}, { branch: 'main' })
    expect(await lookups.forCheckout('/p')).not.toHaveProperty('target')
    await vi.waitFor(async () =>
      expect(await lookups.forCheckout('/p')).toMatchObject({
        target: { repository: 'org/project' },
      }),
    )
  })

  it('has that in a fresh read there, which Ship asks for as its form opens', async () => {
    const { lookups } = github({}, { branch: 'main' })
    expect(await lookups.forCheckout('/p', true)).toMatchObject({
      target: { repository: 'org/project', defaultBranch: 'develop' },
    })
    const silent = github(
      {
        fork: () => {
          throw new Error('HTTP 502')
        },
      },
      { branch: 'main' },
    )
    expect(await silent.lookups.forCheckout('/p', true)).toMatchObject({
      available: true,
      branch: 'main',
    })
  })

  it('looks again after an action on the pull request in the original', async () => {
    const { lookups, run } = github({ upstream: [mine()] })
    const lists = () => run.mock.calls.filter(([args]) => args[1] === 'list').length
    await lookups.forCheckout('/p')
    await lookups.forCheckout('/p')
    expect(lists()).toBe(2)
    lookups.invalidateRepository('Org/Project')
    await lookups.forCheckout('/p')
    expect(lists()).toBe(4)
  })
})

describe("putting a pull request's branch into a folder", () => {
  const target = { repository: 'Leonxlnx/tastecode', number: 7 }
  const checkouts = (run: GhRunner) =>
    new CheckoutPullRequests({ run, account: async () => signedIn })

  it('runs gh in that folder and says which branch it is on then', async () => {
    const root = await repository()
    commit(root, 'first')
    // gh puts the owner before a fork's branch named like the default one.
    const run = vi.fn<GhRunner>(async () => git(root, 'switch', '-q', '-c', 'mara/main'))
    expect(await checkouts(run).checkout(root, target)).toEqual({ branch: 'mara/main' })
    expect(run).toHaveBeenCalledExactlyOnceWith(
      ['pr', 'checkout', '7', '--repo', 'Leonxlnx/tastecode'],
      { cwd: root, timeoutMs: 600_000 },
    )
  })

  it.each([
    [
      'work that would be lost',
      [
        'From https://github.com/Leonxlnx/tastecode',
        ' * [new ref]         refs/pull/7/head -> fix',
        'error: Your local changes to the following files would be overwritten by checkout:',
        '\tsrc/app.ts',
        'Please commit your changes or stash them before you switch branches.',
        'Aborting',
        'failed to run git: exit status 1',
      ],
      'Cannot switch to pull request #7: local changes to src/app.ts would be overwritten. Commit or stash them first.',
    ],
    [
      'a branch of that name with commits of its own',
      [
        "Switched to branch 'fix'",
        'fatal: Not possible to fast-forward, aborting.',
        'failed to run git: exit status 128',
      ],
      'The branch of pull request #7 is already here with other commits, so it was left as it is. Rename or delete that branch, then check out again.',
    ],
    [
      'the same from a fork',
      [
        'From https://github.com/Leonxlnx/tastecode',
        ' ! [rejected]        refs/pull/7/head -> fix  (non-fast-forward)',
        'failed to run git: exit status 1',
      ],
      'The branch of pull request #7 is already here with other commits, so it was left as it is. Rename or delete that branch, then check out again.',
    ],
    [
      'a branch open in another folder',
      [
        "fatal: refusing to fetch into branch 'refs/heads/fix' checked out at '/work/other'",
        'failed to run git: exit status 128',
      ],
      'Cannot switch to pull request #7: already checked out at /work/other.',
    ],
    [
      'nobody signed in',
      ['To get started with GitHub CLI, please run:  gh auth login'],
      'Sign in to the GitHub CLI to check out pull requests.',
    ],
    [
      'anything else',
      [
        'From https://github.com/Leonxlnx/tastecode',
        'fatal: unable to write new index file',
        'failed to run git: exit status 128',
      ],
      'unable to write new index file',
    ],
  ])('says why it could not: %s', async (_name, stderr, words) => {
    const run: GhRunner = async () => {
      throw new GhError(stderr[0]!, `${stderr.join('\n')}\n`)
    }
    await expect(checkouts(run).checkout(await folder(), target)).rejects.toThrow(new Error(words))
  })

  it('tells a folder that is gone from a gh that is', async () => {
    const run = vi.fn<GhRunner>(async () => {
      throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })
    })
    const root = await folder()
    await expect(checkouts(run).checkout(path.join(root, 'gone'), target)).rejects.toThrow(
      'is gone (moved or deleted)',
    )
    expect(run).not.toHaveBeenCalled()
    await expect(checkouts(run).checkout(root, target)).rejects.toThrow('Install the GitHub CLI')
  })
})

describe('opening a pull request for a checkout', () => {
  const created = 'https://github.com/Leonxlnx/tastecode/pull/1801\n'

  function creator(
    output: (args: string[]) => Promise<string>,
    git: Parameters<typeof fakeGit>[1] & { branch?: string } = {},
  ) {
    const run = vi.fn<GhRunner>((args) =>
      args.at(-1) === 'isFork,parent' ? Promise.resolve(NO_FORK) : output(args),
    )
    const lookups = new CheckoutPullRequests({
      run,
      account: async () => signedIn,
      git: fakeGit(git.branch, git),
      now: () => 1_000,
    })
    return { lookups, run }
  }

  const request = {
    title: 'feat: review\n  commits',
    body: 'Why\n\n- "quoted" & $HOME',
    draft: false,
  }

  it('runs gh with the head, the default branch and a one-line title, the body on stdin', async () => {
    const { lookups, run } = creator(async (args) => (args[1] === 'create' ? created : '[]'))

    expect(await lookups.create('/p', request)).toEqual({
      repository: 'Leonxlnx/tastecode',
      number: 1801,
      url: 'https://github.com/Leonxlnx/tastecode/pull/1801',
    })
    expect(run).toHaveBeenCalledWith(
      [
        'pr',
        'create',
        '--repo=Leonxlnx/personalharness',
        '--head=feature/pr-chip',
        '--base=main',
        '--title=feat: review commits',
        '--body-file=-',
      ],
      { stdin: 'Why\n\n- "quoted" & $HOME', timeoutMs: 60_000 },
    )
  })

  it('opens a draft into the base the user chose', async () => {
    const { lookups, run } = creator(async () => `Creating pull request\n\n${created}`)
    await lookups.create('/p', { ...request, base: 'nightly', draft: true })
    expect(run.mock.calls.at(-1)?.[0]).toEqual(
      expect.arrayContaining(['--base=nightly', '--draft']),
    )
  })

  it('asks GitHub for the default branch when the checkout does not know it', async () => {
    const { lookups, run } = creator(
      async (args) =>
        args[0] === 'repo' ? JSON.stringify({ defaultBranchRef: { name: 'trunk' } }) : created,
      { defaultBranch: null },
    )
    await lookups.create('/p', request)
    expect(run.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([
      ['repo', 'view'],
      ['repo', 'view'],
      ['pr', 'create'],
    ])
    expect(run.mock.calls.at(-1)?.[0]).toContain('--base=trunk')
  })

  it('refuses the default branch and a branch that is not pushed under its name', async () => {
    const never = async () => {
      throw new Error('gh must not run')
    }
    await expect(creator(never, { branch: 'main' }).lookups.create('/p', request)).rejects.toThrow(
      'A pull request needs a branch other than main. Switch branches first.',
    )
    await expect(creator(never, { upstream: null }).lookups.create('/p', request)).rejects.toThrow(
      'Push the branch before opening a pull request.',
    )
    await expect(
      creator(never, { upstream: 'origin/main' }).lookups.create('/p', request),
    ).rejects.toThrow('Push the branch before opening a pull request.')
    await expect(
      creator(never).lookups.create('/p', { ...request, base: 'feature/pr-chip' }),
    ).rejects.toThrow('A pull request needs a branch other than feature/pr-chip.')
  })

  it('says why gh refused in words the user can act on', async () => {
    const refused = (message: string) =>
      creator(async () => {
        throw new Error(message)
      }).lookups.create('/p', request)
    await expect(
      refused('a pull request for branch "feature/pr-chip" into branch "main" already exists:'),
    ).rejects.toThrow('feature/pr-chip already has an open pull request into main.')
    await expect(
      refused('pull request create failed: GraphQL: No commits between main and feature/pr-chip'),
    ).rejects.toThrow('feature/pr-chip has no commits that main does not have.')
    await expect(refused('HTTP 502')).rejects.toThrow('HTTP 502')
    await expect(creator(async () => 'done').lookups.create('/p', request)).rejects.toThrow(
      'GitHub CLI did not report the new pull request.',
    )
  })

  it('looks the branch up again afterwards, whether or not gh succeeded', async () => {
    let fail = false
    const { lookups, run } = creator(async (args) => {
      if (args[1] === 'list') return '[]'
      if (fail) throw new Error('already exists')
      return created
    })
    await lookups.forCheckout('/p')
    await lookups.create('/p', request)
    await lookups.forCheckout('/p')
    fail = true
    await expect(lookups.create('/p', request)).rejects.toThrow()
    await lookups.forCheckout('/p')
    expect(run.mock.calls.filter(([args]) => args[1] === 'list')).toHaveLength(3)
  })
})

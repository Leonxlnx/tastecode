import { methods } from '@harness/contracts'
import type { HostMessage, RepoClientMessage } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every answer against the real protocol, so
// what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { MethodName, ResultOf } from '../core/dev'
import type { CheckoutPullRequestResult } from '../core/dev-git'
import { createProjectsStore } from '../core/projects'
import type { Kept } from '../core/types'
import { createRepoService, noIdentity, REPO_WORDS, said, stateOf } from './write'

type Projects = ResultOf<'projects.list'>['projects']

const PROJECTS: Projects = [
  {
    path: 'E:/work/app',
    name: 'app',
    pinned: false,
    createdAt: 1,
    sessions: [
      { id: 'th-1', title: 'In the folder', provider: 'codex', createdAt: 1, running: false },
      {
        id: 'th-own',
        title: 'In a checkout of its own',
        provider: 'codex',
        createdAt: 2,
        running: false,
        worktreeBranch: 'tastecode/th-own',
        worktreePath: 'E:/checkouts/th-own/app',
      },
    ],
  },
]

const HASH = 'a'.repeat(40)
const checkout = (over: Partial<CheckoutPullRequestResult> = {}): CheckoutPullRequestResult => ({
  available: true,
  branch: 'feature',
  repository: 'owner/app',
  defaultBranch: 'main',
  upstream: 'origin/feature',
  ahead: 0,
  fetchedAt: 1,
  ...over,
})
const openPr = {
  repository: 'owner/app',
  number: 12,
  title: 'Add the thing',
  url: 'https://github.com/owner/app/pull/12',
  state: 'OPEN' as const,
  isDraft: false,
  checks: 'pending' as const,
  headRefName: 'feature',
  baseRefName: 'main',
}

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function memory(): Kept {
  const all = new Map<string, string>()
  return {
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

function engine(answers: Answers = {}, kept = memory()) {
  const all: Answers = { 'projects.list': () => ({ projects: PROJECTS }), ...answers }
  const resolver: TestRequestResolver = (method, params) => {
    // What the engine asks must be what the server takes.
    methods[method].params.parse(params)
    const answer = all[method]
    if (!answer) throw new Error(`Unhandled test request: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const projects = createProjectsStore(connection)
  const out: HostMessage[] = []
  const service = createRepoService({ connection, projects, kept, emit: (m) => out.push(m) })
  const calls = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  /** Sends one message and waits for its answer. */
  const ask = async (message: Extract<RepoClientMessage, { id: string }>) => {
    service.handle(message)
    for (let i = 0; i < 50; i++) {
      const answer = out.find((one) => 'id' in one && one.id === message.id)
      if (answer) return answer
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    throw new Error(`No answer to ${message.type}`)
  }
  return { ask, calls, out, service }
}

describe('stateOf: what the branch can do next', () => {
  it('offers nothing outside git, on a detached HEAD or before the first commit', () => {
    expect(stateOf(undefined)).toEqual({})
    for (const reason of ['not_git', 'detached', 'no_branch'] as const)
      expect(stateOf({ available: false, reason, fetchedAt: 1 })).toEqual({})
  })

  it('pushes commits its upstream lacks, with their count', () => {
    expect(stateOf(checkout({ ahead: 2 }))).toEqual({
      branch: 'feature',
      push: { ahead: 2, upstream: 'origin/feature' },
      defaultBranch: 'main',
    })
  })

  it('publishes a branch never pushed only when origin is on GitHub', () => {
    const { upstream: _none, ahead: _zero, ...unpushed } = checkout()
    expect(stateOf(unpushed).push).toEqual({ ahead: 0 })
    const elsewhere = { ...unpushed, available: false, reason: 'no_remote' as const }
    delete (elsewhere as { repository?: string }).repository
    expect(stateOf(elsewhere)).toEqual({
      branch: 'feature',
      github: 'no-github',
      defaultBranch: 'main',
    })
  })

  it('still pushes to a remote that isn’t GitHub, but opens no pull request there', () => {
    const state = stateOf({
      available: false,
      reason: 'no_remote',
      branch: 'feature',
      upstream: 'origin/feature',
      ahead: 1,
      fetchedAt: 1,
    })
    expect(state).toEqual({
      branch: 'feature',
      push: { ahead: 1, upstream: 'origin/feature' },
      github: 'no-github',
    })
  })

  it('publishes a branch that tracks another one under its own name', () => {
    // `git checkout -b fix origin/main` leaves it tracking main; the push goes to origin/fix.
    const made = { branch: 'fix/login', upstream: 'origin/main', ahead: 1 }
    expect(stateOf(checkout(made)).push).toEqual({ ahead: 0, remote: 'origin' })
    expect(stateOf(checkout({ ...made, upstream: 'fork/login' })).push).toEqual({
      ahead: 0,
      remote: 'fork',
    })
    expect(stateOf(checkout({ ...made, upstream: 'origin/fix/login' })).push).toEqual({
      ahead: 1,
      upstream: 'origin/fix/login',
    })
    // Made from a local branch, it is on no remote at all.
    expect(stateOf(checkout({ ...made, upstream: 'main' })).push).toEqual({ ahead: 0 })
  })

  it('opens a pull request only from a pushed, up-to-date branch that isn’t the default', () => {
    expect(stateOf(checkout()).create).toEqual({ branch: 'feature', base: 'main' })
    expect(stateOf(checkout({ ahead: 1 })).create).toBeUndefined()
    expect(stateOf(checkout({ branch: 'main', upstream: 'origin/main' })).create).toBeUndefined()
    expect(stateOf(checkout({ upstream: 'fork/feature' })).create).toBeUndefined()
    // A fork's checked out branch belongs to a pull request that is there.
    expect(stateOf(checkout({ upstream: 'mara:feature' })).create).toBeUndefined()
  })

  it('opens a fork’s where it was forked from', () => {
    const fork = checkout({ target: { repository: 'org/app', defaultBranch: 'next' } })
    expect(stateOf(fork)).toMatchObject({
      defaultBranch: 'main',
      create: { branch: 'feature', base: 'next' },
      into: { repo: 'org/app', base: 'next' },
    })
    // Its default branch isn't known: never the fork's own in its place.
    const unsure = stateOf(checkout({ target: { repository: 'org/app' } }))
    expect(unsure.create).toEqual({ branch: 'feature' })
    expect(unsure.into).toEqual({ repo: 'org/app' })
  })

  it('pushes to a checked out pull request’s own branch', () => {
    expect(stateOf(checkout({ upstream: 'mara:feature', ahead: 2 })).push).toEqual({
      ahead: 2,
      upstream: 'mara:feature',
    })
    // Also one that has a slash in it, and one that is here under another name.
    const theirs = { branch: 'pr-7', upstream: 'mara:fix/login' }
    expect(stateOf(checkout({ ...theirs, ahead: 1 })).push).toEqual({
      ahead: 1,
      upstream: 'mara:fix/login',
    })
    expect(stateOf(checkout({ ...theirs, ahead: 0 })).push).toBeUndefined()
  })

  it('without gh, or signed out, pushes but opens no pull request', () => {
    const missing = stateOf(checkout({ available: false, reason: 'gh_missing', ahead: 1 }))
    expect(missing).toEqual({
      branch: 'feature',
      push: { ahead: 1, upstream: 'origin/feature' },
      github: 'no-gh',
      defaultBranch: 'main',
    })
    const out = stateOf(checkout({ available: false, reason: 'signed_out' }))
    expect(out.create).toBeUndefined()
    expect(out.github).toBe('signed-out')
  })

  it('shows the branch’s pull request, and offers no second one while it’s open', () => {
    const state = stateOf(checkout({ pullRequest: openPr }))
    expect(state.create).toBeUndefined()
    expect(state.pr).toEqual({
      repo: 'owner/app',
      number: 12,
      title: 'Add the thing',
      url: 'https://github.com/owner/app/pull/12',
      state: 'open',
      checks: 'pending',
      branch: 'feature',
      base: 'main',
    })
    expect(stateOf(checkout({ pullRequest: { ...openPr, isDraft: true } })).pr?.state).toBe('draft')
    // A merged one's checks no longer count, and a new pull request can be opened.
    const merged = stateOf(checkout({ pullRequest: { ...openPr, state: 'MERGED' } }))
    expect(merged.pr).toMatchObject({ state: 'merged', checks: '' })
    expect(merged.create).toEqual({ branch: 'feature', base: 'main' })
  })

  it('carries GitHub’s review decision while the pull request is open', () => {
    const decided = (reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED') =>
      stateOf(checkout({ pullRequest: { ...openPr, reviewDecision } })).pr?.review
    expect(decided('APPROVED')).toBe('approved')
    expect(decided('CHANGES_REQUESTED')).toBe('changes')
    expect(decided('REVIEW_REQUIRED')).toBe('required')
    expect(stateOf(checkout({ pullRequest: openPr })).pr).not.toHaveProperty('review')
    // A merged one's review no longer decides anything either.
    const merged = stateOf(
      checkout({ pullRequest: { ...openPr, state: 'MERGED', reviewDecision: 'APPROVED' } }),
    )
    expect(merged.pr).not.toHaveProperty('review')
  })
})

describe('the repo.* messages against the server', () => {
  it('commits everything Changes shows, new files included, in the project folder', async () => {
    const { ask, calls } = engine({
      'workspace.commit': () => ({ commit: HASH, branch: 'feature' }),
    })
    const answer = await ask({
      type: 'repo.commit',
      id: 'c1',
      path: 'E:/work/app',
      message: 'Fix it',
    })
    expect(answer).toEqual({ type: 'repo.committed', id: 'c1', commit: HASH, branch: 'feature' })
    expect(calls('workspace.commit')).toEqual([
      { projectPath: 'E:/work/app', message: 'Fix it', includeUntracked: true },
    ])
  })

  it('commits only the files it is given, and drafts the message for those', async () => {
    const { ask, calls } = engine({
      'workspace.commitFiles': () => ({ commit: HASH }),
      'backgroundModel.generateCommitMessage': () => ({ message: 'One' }),
    })
    const place = { path: 'E:/work/app', files: ['src/one.ts'] }
    await ask({ type: 'repo.draft', id: 'd1', ...place })
    expect(await ask({ type: 'repo.commit', id: 'c1', ...place, message: 'One' })).toEqual({
      type: 'repo.committed',
      id: 'c1',
      commit: HASH,
    })
    const sent = { projectPath: 'E:/work/app', files: ['src/one.ts'] }
    expect(calls('backgroundModel.generateCommitMessage')).toEqual([sent])
    expect(calls('workspace.commitFiles')).toEqual([{ ...sent, message: 'One' }])
    expect(calls('workspace.commit')).toEqual([])
    const without = [{ path: 'src/one.ts', hunks: ['h2'] }]
    await ask({ type: 'repo.commit', id: 'c2', ...place, message: 'Part', without })
    expect(calls('workspace.commitFiles')[1]).toEqual({ ...sent, message: 'Part', without })
  })

  it('names the chat when it works in the folder, not when it has a checkout of its own', async () => {
    const { ask, calls } = engine({
      'workspace.commit': () => ({ commit: HASH }),
      'workspace.push': () => ({ branch: 'feature', remote: 'origin' }),
    })
    await ask({ type: 'repo.commit', id: 'c1', path: 'E:/work/app', inChat: 'th-1', message: 'A' })
    await ask({ type: 'repo.push', id: 'p1', path: 'E:/work/app', inChat: 'th-own' })
    expect(calls('workspace.commit')[0]).toMatchObject({ threadId: 'th-1' })
    expect(calls('workspace.push')).toEqual([{ projectPath: 'E:/work/app' }])
  })

  it('stops what runs in the folder, and says nothing of a server that can’t', async () => {
    const { calls, out, service } = engine({ 'workspace.stopWrites': () => ({ stopped: true }) })
    service.handle({ type: 'repo.stop', path: 'E:/work/app', inChat: 'th-1' })
    await vi.waitFor(() =>
      expect(calls('workspace.stopWrites')).toEqual([
        { projectPath: 'E:/work/app', threadId: 'th-1' },
      ]),
    )
    const old = engine()
    old.service.handle({ type: 'repo.stop', path: 'E:/work/app' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect([...out, ...old.out].filter((one) => one.type.startsWith('repo.'))).toEqual([])
  })

  it('commits, branches and pushes a chat with its own checkout there, never in the project folder', async () => {
    const { ask, calls } = engine({
      'workspace.commit': () => ({ commit: HASH }),
      'workspace.createBranch': () => ({ branch: 'next' }),
      'workspace.push': () => ({ branch: 'tastecode/th-own', remote: 'origin' }),
      'backgroundModel.generateCommitMessage': () => ({ message: 'Drafted' }),
      'pullRequests.forCheckout': () => checkout(),
    })
    const own = 'E:\\checkouts\\th-own\\app'
    await ask({ type: 'repo.read', id: 'r1', path: own, inChat: 'th-own' })
    await ask({ type: 'repo.draft', id: 'd1', path: own, inChat: 'th-own' })
    await ask({ type: 'repo.commit', id: 'c1', path: own, inChat: 'th-own', message: 'A' })
    await ask({ type: 'repo.branch', id: 'b1', path: own, inChat: 'th-own', branch: 'next' })
    await ask({ type: 'repo.push', id: 'p1', path: own, inChat: 'th-own' })
    // Named without its chat, the checkout is still its chat's.
    await ask({ type: 'repo.push', id: 'p2', path: own })
    const place = { projectPath: 'E:/work/app', threadId: 'th-own' }
    expect(calls('pullRequests.forCheckout')).toEqual([place])
    expect(calls('backgroundModel.generateCommitMessage')).toEqual([place])
    expect(calls('workspace.commit')).toEqual([{ ...place, message: 'A', includeUntracked: true }])
    expect(calls('workspace.createBranch')).toEqual([{ ...place, branch: 'next' }])
    expect(calls('workspace.push')).toEqual([place, place])
    // The checkout never becomes a project of its own.
    expect(calls('projects.add')).toEqual([])
  })

  it('finds the server’s id for a chat the window named itself', async () => {
    const kept = memory()
    kept.setItem('tastecode.ui.chatAliases', JSON.stringify([['ui-7', 'th-1']]))
    const { ask, calls } = engine(
      { 'workspace.push': () => ({ branch: 'f', remote: 'origin' }) },
      kept,
    )
    await ask({ type: 'repo.push', id: 'p1', path: 'E:\\work\\app\\', inChat: 'ui-7' })
    expect(calls('workspace.push')).toEqual([{ projectPath: 'E:/work/app', threadId: 'th-1' }])
  })

  it('tells the server about a folder it doesn’t know before writing there', async () => {
    const { ask, calls } = engine({
      'projects.add': () => ({ path: 'E:/other', name: 'other', pinned: false, createdAt: 3 }),
      'workspace.commit': () => ({ commit: HASH }),
    })
    await ask({ type: 'repo.commit', id: 'c1', path: 'E:\\other', message: 'First' })
    expect(calls('projects.add')).toEqual([{ path: 'E:\\other' }])
    expect(calls('workspace.commit')[0]).toMatchObject({ projectPath: 'E:/other' })
  })

  it('says why nothing was committed', async () => {
    const { ask } = engine({
      'workspace.commit': () => {
        throw new Error('There is nothing to commit.')
      },
    })
    expect(await ask({ type: 'repo.commit', id: 'c1', path: 'E:/work/app', message: 'A' })).toEqual(
      { type: 'repo.committed', id: 'c1', error: 'There is nothing to commit.' },
    )
  })

  // QA round 10, bug 7: git's own answer, as the server passes it on (its first four lines).
  const NO_IDENTITY = [
    'Author identity unknown',
    '*** Please tell me who you are.',
    'Run',
    'git config --global user.email "you@example.com"',
  ].join('\n')

  it('says how to set a name and e-mail when git has none', async () => {
    const { ask } = engine({
      'workspace.commit': () => {
        throw new Error(NO_IDENTITY)
      },
    })
    expect(await ask({ type: 'repo.commit', id: 'c1', path: 'E:/work/app', message: 'A' })).toEqual(
      { type: 'repo.committed', id: 'c1', error: REPO_WORDS.identity },
    )
    expect(REPO_WORDS.identity.split('\n')).toEqual([
      'Git doesn’t know your name and e-mail yet. Set them once in a terminal, then commit again:',
      'git config --global user.name "Your Name"',
      'git config --global user.email "you@example.com"',
    ])
  })

  it('knows git’s answers for a missing identity, and only those', () => {
    expect(noIdentity(NO_IDENTITY)).toBe(true)
    expect(noIdentity("fatal: unable to auto-detect email address (got 'leon@PC.(none)')")).toBe(
      true,
    )
    expect(noIdentity('fatal: empty ident name (for <>) not allowed')).toBe(true)
    expect(noIdentity('There is nothing to commit.')).toBe(false)
    expect(noIdentity('error: pathspec did not match')).toBe(false)
  })

  it('says why a push was refused, and when there’s no remote', async () => {
    const rejected =
      'origin has commits this branch does not have. Pull them first, then push again.'
    const { ask } = engine({
      'workspace.push': () => {
        throw new Error(rejected)
      },
    })
    expect(await ask({ type: 'repo.push', id: 'p1', path: 'E:/work/app' })).toEqual({
      type: 'repo.pushed',
      id: 'p1',
      error: rejected,
    })
    const none = engine({
      'workspace.push': () => {
        throw new Error('This checkout has no remote to push to.')
      },
    })
    expect(await none.ask({ type: 'repo.push', id: 'p2', path: 'E:/work/app' })).toMatchObject({
      error: 'This checkout has no remote to push to.',
    })
  })

  it('reads the branch, and asks GitHub again when told to', async () => {
    const { ask, calls } = engine({
      'pullRequests.forCheckout': () => checkout({ ahead: 3 }),
    })
    const answer = await ask({ type: 'repo.read', id: 'r1', path: 'E:/work/app', fresh: true })
    expect(answer).toEqual({
      type: 'repo.state',
      id: 'r1',
      state: {
        branch: 'feature',
        push: { ahead: 3, upstream: 'origin/feature' },
        defaultBranch: 'main',
      },
    })
    expect(calls('pullRequests.forCheckout')).toEqual([
      { projectPath: 'E:/work/app', refresh: true },
    ])
  })

  it('without gh: says so in the state, and passes the server’s words when asked anyway', async () => {
    const { ask } = engine({
      'pullRequests.forCheckout': () => checkout({ available: false, reason: 'gh_missing' }),
      'pullRequests.create': () => {
        throw new Error('Install the GitHub CLI to open pull requests.')
      },
    })
    const read = await ask({ type: 'repo.read', id: 'r1', path: 'E:/work/app' })
    expect(read).toMatchObject({ state: { github: 'no-gh' } })
    const pr = { title: 'T', body: '', draft: false }
    expect(await ask({ type: 'repo.pr', id: 'o1', path: 'E:/work/app', ...pr })).toEqual({
      type: 'repo.opened',
      id: 'o1',
      error: 'Install the GitHub CLI to open pull requests.',
    })
  })

  it('signed out of gh: the state says so', async () => {
    const { ask } = engine({
      'pullRequests.forCheckout': () => checkout({ available: false, reason: 'signed_out' }),
    })
    expect(await ask({ type: 'repo.read', id: 'r1', path: 'E:/work/app' })).toMatchObject({
      state: { branch: 'feature', github: 'signed-out' },
    })
  })

  it('opens a pull request, and says so when the branch already has one', async () => {
    let made = false
    const { ask, calls } = engine({
      'pullRequests.create': () => {
        if (made) throw new Error('feature already has an open pull request into main.')
        made = true
        return { repository: 'owner/app', number: 12, url: 'https://github.com/owner/app/pull/12' }
      },
    })
    const input = { title: 'Add the thing', body: 'Why', draft: true, base: 'main' }
    expect(await ask({ type: 'repo.pr', id: 'o1', path: 'E:/work/app', ...input })).toEqual({
      type: 'repo.opened',
      id: 'o1',
      pr: { repo: 'owner/app', number: 12, url: 'https://github.com/owner/app/pull/12' },
    })
    expect(calls('pullRequests.create')).toEqual([{ projectPath: 'E:/work/app', ...input }])
    expect(await ask({ type: 'repo.pr', id: 'o2', path: 'E:/work/app', ...input })).toMatchObject({
      error: 'feature already has an open pull request into main.',
    })
  })

  it('names the repository the form showed for a fork’s pull request', async () => {
    const { ask, calls } = engine({
      'pullRequests.create': () => ({
        repository: 'org/app',
        number: 12,
        url: 'https://github.com/org/app/pull/12',
      }),
    })
    const input = { title: 'Add the thing', body: 'Why', draft: false, base: 'next' }
    await ask({ type: 'repo.pr', id: 'o1', path: 'E:/work/app', ...input, repo: 'org/app' })
    expect(calls('pullRequests.create')).toEqual([
      { projectPath: 'E:/work/app', ...input, repository: 'org/app' },
    ])
  })

  it('drafts a message with the background model', async () => {
    const { ask } = engine({
      'backgroundModel.generateCommitMessage': () => ({ message: 'fix: keep the thing' }),
    })
    expect(await ask({ type: 'repo.draft', id: 'd1', path: 'E:/work/app' })).toEqual({
      type: 'repo.drafted',
      id: 'd1',
      message: 'fix: keep the thing',
    })
  })

  it('takes back a commit where it was made, or says why it stays', async () => {
    let pushed = false
    const { ask, calls } = engine({
      'workspace.undoCommit': () => {
        if (pushed) throw new Error('This commit is pushed already, so it stays.')
        return {}
      },
    })
    const message = { path: 'E:/work/app', inChat: 'th-1', commit: HASH }
    expect(await ask({ type: 'repo.undo', id: 'u1', ...message })).toEqual({
      type: 'repo.undone',
      id: 'u1',
    })
    expect(calls('workspace.undoCommit')).toEqual([
      { projectPath: 'E:/work/app', threadId: 'th-1', commit: HASH },
    ])
    pushed = true
    expect(await ask({ type: 'repo.undo', id: 'u2', ...message })).toEqual({
      type: 'repo.undone',
      id: 'u2',
      error: 'This commit is pushed already, so it stays.',
    })
  })

  it('starts a new branch in the folder, or says why it couldn’t', async () => {
    let taken = false
    const { ask, calls } = engine({
      'workspace.createBranch': (params: { branch: string }) => {
        if (taken) throw new Error(`A branch named ${params.branch} already exists.`)
        taken = true
        return { branch: params.branch }
      },
    })
    const message = { path: 'E:/work/app', inChat: 'th-1', branch: 'fix-login' }
    expect(await ask({ type: 'repo.branch', id: 'b1', ...message })).toEqual({
      type: 'repo.branched',
      id: 'b1',
      branch: 'fix-login',
    })
    expect(calls('workspace.createBranch')).toEqual([
      { projectPath: 'E:/work/app', threadId: 'th-1', branch: 'fix-login' },
    ])
    expect(await ask({ type: 'repo.branch', id: 'b2', ...message })).toEqual({
      type: 'repo.branched',
      id: 'b2',
      error: 'A branch named fix-login already exists.',
    })
  })

  it('a server from before these methods: says so, and offers nothing', async () => {
    const { ask } = engine({
      'pullRequests.forCheckout': () => {
        throw new Error('unknown method: pullRequests.forCheckout')
      },
    })
    expect(await ask({ type: 'repo.read', id: 'r1', path: 'E:/work/app' })).toEqual({
      type: 'repo.state',
      id: 'r1',
      state: {},
      error: REPO_WORDS.unsupported,
    })
    expect(said(new Error(''), 'fallback')).toBe('fallback')
  })
})

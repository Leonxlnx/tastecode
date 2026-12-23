import { describe, expect, it, vi } from 'vitest'
import type { PullRequestAction } from '@harness/contracts'
import type { GhRunner } from './pull-requests.js'
import {
  GhError,
  githubRepositoryFromRemote,
  githubSetupCommand,
  PullRequestService,
} from './pull-requests.js'

const comparison = { headRefOid: 'head-a', baseRefOid: 'base' }

const authored = pullRequest({
  id: 'PR_authored',
  number: 7,
  title: 'Authored change',
  repository: 'Blueemi/harness',
  updatedAt: '2026-08-09T12:00:00Z',
})

const reviewing = pullRequest({
  id: 'PR_reviewing',
  number: 9,
  title: 'Needs my review',
  repository: 'friend/project',
  updatedAt: '2026-08-09T13:00:00Z',
})

const historicalDraft = pullRequest({
  id: 'PR_draft',
  number: 5,
  title: 'Earlier draft',
  repository: 'Blueemi/harness',
  // Newer history sorts ahead of older active work.
  updatedAt: '2026-08-10T11:00:00Z',
  state: 'CLOSED',
  isDraft: true,
})

describe('GitHub CLI setup commands', () => {
  it('uses the official platform install command and fixed login command', () => {
    expect(githubSetupCommand('install', 'darwin')).toBe('brew install gh')
    expect(githubSetupCommand('install', 'win32')).toBe('winget install --id GitHub.cli')
    expect(githubSetupCommand('login', 'linux')).toBe('gh auth login')
    expect(() => githubSetupCommand('install', 'linux')).toThrow(/not scripted/)
  })
})

describe('PullRequestService', () => {
  it('combines authored and reviewing history across states without duplicating a pull request', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (isMergeStateRead(args)) return mergeStatePage(args, 'DIRTY')
      const qualifier =
        args.find((argument) => argument.startsWith('q=')) ??
        (args.includes('--author')
          ? 'author:@me'
          : args.includes('--review-requested')
            ? 'review-requested:@me'
            : 'reviewed-by:@me')
      const nodes = qualifier.includes('author:@me')
        ? [authored, historicalDraft]
        : qualifier.includes('review-requested:@me')
          ? [authored, reviewing]
          : [reviewing]
      return args[0] === 'search'
        ? JSON.stringify(nodes.map(searchItem))
        : searchPage(nodes.filter((item) => item.state === 'OPEN'))
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      now: () => 100,
      resolveProjects: async () => new Map([['blueemi/harness', '/work/harness']]),
    })

    const result = await service.list(['/work/harness'])

    expect(result.account.login).toBe('Blueemi')
    expect(result.items.map((item) => item.id)).toEqual(['PR_draft', 'PR_reviewing', 'PR_authored'])
    expect(result.items.find((item) => item.id === 'PR_authored')).toMatchObject({
      relationship: 'both',
      localProjectPath: '/work/harness',
      mergeStateStatus: 'DIRTY',
    })
    expect(result.items.find((item) => item.id === 'PR_reviewing')?.relationship).toBe('reviewing')
    expect(result.items.find((item) => item.id === 'PR_draft')).toMatchObject({
      state: 'CLOSED',
      isDraft: true,
      relationship: 'authored',
    })
    expect(result.items.find((item) => item.id === 'PR_draft')?.mergeStateStatus).toBeUndefined()

    await service.list(['/work/harness'])
    // The account, six searches, and one merge-state read per open search page.
    expect(run).toHaveBeenCalledTimes(10)

    await service.action('Blueemi/harness', 7, { type: 'set_draft', draft: true })
    const afterAction = await service.list(['/work/harness'])
    expect(afterAction.items.find((item) => item.id === 'PR_authored')).toMatchObject({
      state: 'OPEN',
      isDraft: true,
    })
    // The mutation is one gh process. Returning to the list reuses and patches
    // the complete cache instead of launching all six searches again.
    expect(run).toHaveBeenCalledTimes(11)
  })

  it('keeps an action taken while a list refresh was still loading', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let searches = 0
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (isMergeStateRead(args)) return mergeStatePage(args, 'CLEAN')
      const search = args[0] === 'search' || args.some((argument) => argument.startsWith('q='))
      if (!search) return ''
      searches += 1
      await gate
      const nodes = [authored]
      return args[0] === 'search'
        ? JSON.stringify(nodes.map(searchItem))
        : searchPage(nodes.filter((item) => item.state === 'OPEN'))
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      now: () => 100,
      resolveProjects: async () => new Map(),
    })

    const refreshing = service.list([], true)
    await vi.waitFor(() => expect(searches).toBeGreaterThan(0))
    await service.action('Blueemi/harness', 7, { type: 'close' })
    release()

    // The searches ran before the close; their row must not open the pull request again.
    expect((await refreshing).items.find((item) => item.number === 7)?.state).toBe('CLOSED')
    expect((await service.list([])).items.find((item) => item.number === 7)?.state).toBe('CLOSED')
  })

  it('pages open searches in small steps and retries a gateway timeout with a smaller page', async () => {
    const open = Array.from({ length: 7 }, (_, index) =>
      pullRequest({
        id: `PR_open_${index}`,
        number: 100 + index,
        title: `Open change ${index}`,
        repository: 'Blueemi/harness',
        updatedAt: `2026-08-09T1${index}:00:00Z`,
      }),
    )
    const pages: string[] = []
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[0] === 'search') return '[]'
      if (isMergeStateRead(args)) return mergeStatePage(args, 'BLOCKED')
      if (!args.includes('q=is:pr is:open author:@me sort:updated-desc')) return searchPage([])
      const first = args[args.indexOf('-F') + 1]
      const cursor = args.find((argument) => argument.startsWith('cursor='))
      pages.push(`${first} ${cursor ?? 'start'}`)
      // GitHub's edge gives up on a page of many cold pull requests.
      if (first === 'first=20') throw new Error('gh: HTTP 502')
      return cursor
        ? searchPage(open.slice(5))
        : searchPage(open.slice(0, 5), { hasNextPage: true, endCursor: 'page-2' })
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      resolveProjects: async () => new Map(),
    })

    const result = await service.list([])

    const query = run.mock.calls
      .flatMap(([args]) => args)
      .find((argument) => argument.startsWith('query=query($q:String!,$first:Int!'))
    expect(query).toContain('first:$first')
    expect(query).not.toContain('first:100')
    // Merge state made search pages slow enough to time out at GitHub's edge.
    expect(query).not.toContain('mergeStateStatus')
    expect(pages).toEqual(['first=20 start', 'first=5 start', 'first=5 cursor=page-2'])
    expect(result.truncated).toBe(false)
    expect(result.items).toHaveLength(7)
    // The list's row state and merge filters still get it, one read per page.
    expect(
      run.mock.calls
        .filter(([args]) => isMergeStateRead(args))
        .map(([args]) => args.filter((argument) => argument.startsWith('ids[]=')).length),
    ).toEqual([5, 2])
    expect(result.items.every((item) => item.mergeStateStatus === 'BLOCKED')).toBe(true)
  })

  it('lists open pull requests without merge state when its read fails', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[0] === 'search') return '[]'
      if (isMergeStateRead(args)) throw new Error('gh: HTTP 502')
      return searchPage(
        args.includes('q=is:pr is:open author:@me sort:updated-desc') ? [authored] : [],
      )
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      resolveProjects: async () => new Map(),
    })

    const result = await service.list([])

    expect(result.items).toEqual([
      expect.objectContaining({ id: 'PR_authored', headRefName: 'feature/change' }),
    ])
    expect(result.items[0]?.mergeStateStatus).toBeUndefined()
    expect(result.truncated).toBe(false)
  })

  it('tells a failed account read from a sign-out', async () => {
    const offline = 'Get "https://api.github.com/user": proxyconnect tcp: dial tcp 127.0.0.1:9'
    let userAnswer: () => Promise<string> = async () => JSON.stringify({ login: 'Blueemi' })
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return userAnswer()
      if (isMergeStateRead(args)) return mergeStatePage(args, 'CLEAN')
      return args[0] === 'search' ? '[]' : searchPage([])
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      now: () => 100,
      resolveProjects: async () => new Map(),
    })

    // Offline before any account was read: the read fails, it does not say "sign in".
    userAnswer = async () => {
      throw new Error(offline)
    }
    await expect(service.account(true)).rejects.toThrow('proxyconnect')

    // Offline after one was read: the account stays.
    userAnswer = async () => JSON.stringify({ login: 'Blueemi' })
    await service.account(true)
    userAnswer = async () => {
      throw new Error(offline)
    }
    expect(await service.account(true)).toMatchObject({ authenticated: true, login: 'Blueemi' })
    expect((await service.list([], true)).account.login).toBe('Blueemi')

    // A token GitHub refuses is a sign-out, as gh reports it.
    userAnswer = async () => {
      throw new Error('gh: Bad credentials (HTTP 401)')
    }
    expect(await service.account(true)).toMatchObject({ authenticated: false })
  })

  it('keeps the searches that loaded when others fail', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (isMergeStateRead(args)) return mergeStatePage(args, 'CLEAN')
      if (args[0] === 'search') {
        if (args.includes('--review-requested')) throw new Error('gh: HTTP 500')
        return JSON.stringify(
          args.includes('--author') ? [authored, historicalDraft].map(searchItem) : [],
        )
      }
      // Both attempts at the open authored search time out.
      if (args.includes('q=is:pr is:open author:@me sort:updated-desc')) {
        throw new Error('gh: HTTP 502')
      }
      return searchPage(
        args.includes('q=is:pr is:open review-requested:@me sort:updated-desc') ? [reviewing] : [],
      )
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      resolveProjects: async () => new Map(),
    })

    const result = await service.list([])

    expect(result.items.map((item) => item.id)).toEqual(['PR_draft', 'PR_reviewing', 'PR_authored'])
    // The authored open pull request lists from its history, without merge state.
    expect(result.items.find((item) => item.id === 'PR_authored')).toMatchObject({
      state: 'OPEN',
      relationship: 'authored',
      headRefName: '',
    })
    expect(result.items.find((item) => item.id === 'PR_authored')?.mergeStateStatus).toBeUndefined()
    expect(result.items.find((item) => item.id === 'PR_reviewing')).toMatchObject({
      relationship: 'reviewing',
      mergeStateStatus: 'CLEAN',
    })
    // A failed search is not a capped one: the list says why it is incomplete.
    expect(result.truncated).toBe(false)
    // One search failed with HTTP 500, so the list does not blame a timeout.
    expect(result.searchFailed).toBe('error')
    expect(
      run.mock.calls
        .filter(([args]) => args.includes('q=is:pr is:open author:@me sort:updated-desc'))
        .map(([args]) => args[args.indexOf('-F') + 1]),
    ).toEqual(['first=20', 'first=5'])
  })

  it('does not retry other failures and fails the list only when every search failed', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      throw new Error('gh: Bad credentials (HTTP 401)')
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      resolveProjects: async () => new Map(),
    })

    await expect(service.list([])).rejects.toThrow('HTTP 401')
    // One request for each of the three open searches, none repeated.
    expect(
      run.mock.calls.filter(([args]) => args[0] === 'api' && args[1] === 'graphql'),
    ).toHaveLength(3)
  })

  it('loads detail, checks, review threads, permissions, and repository merge settings', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'api' && args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({
          ...authored,
          mergeStateStatus: 'CLEAN',
          body: 'A useful description',
          createdAt: '2026-08-08T10:00:00Z',
          closedAt: null,
          mergedAt: null,
          headRefOid: 'abc123',
          baseRefOid: 'def456',
          changedFiles: 2,
          mergeable: 'MERGEABLE',
          maintainerCanModify: true,
          autoMergeRequest: null,
          reviewRequests: [{ login: 'pending-reviewer' }],
          assignees: [{ login: 'Blueemi' }],
          labels: [{ name: 'feature', color: '6fbf8e' }],
          milestone: { title: 'Beta' },
          statusCheckRollup: [
            {
              __typename: 'CheckRun',
              name: 'test',
              workflowName: 'Checks',
              status: 'COMPLETED',
              conclusion: 'SUCCESS',
              detailsUrl: 'https://github.com/Blueemi/harness/actions/runs/1',
            },
          ],
          comments: [
            {
              id: 'IC_1',
              databaseId: 11,
              author: { login: 'Blueemi' },
              body: 'hello',
              createdAt: '2026-08-09T10:00:00Z',
              url: 'https://github.com/Blueemi/harness/pull/7#issuecomment-11',
            },
            {
              id: 'IC_2',
              databaseId: 12,
              // A person: GitHub says so, whatever the login ends in.
              author: { login: 'talbot', is_bot: false },
              body: 'hi',
              createdAt: '2026-08-09T10:05:00Z',
              url: 'https://github.com/Blueemi/harness/pull/7#issuecomment-12',
            },
          ],
          reviews: [
            {
              id: 'PRR_1',
              author: { login: 'reviewer' },
              body: 'Looks good',
              state: 'APPROVED',
              submittedAt: '2026-08-09T11:00:00Z',
            },
            // Replying to a review thread submits a comment-only review. It
            // must not hide the approval GitHub still counts.
            {
              id: 'PRR_2',
              author: { login: 'reviewer' },
              body: '',
              state: 'COMMENTED',
              submittedAt: '2026-08-09T11:30:00Z',
            },
            {
              id: 'PRR_3',
              author: { login: 'second-reviewer' },
              body: 'Needs a test',
              state: 'CHANGES_REQUESTED',
              submittedAt: '2026-08-09T09:00:00Z',
            },
            {
              id: 'PRR_4',
              author: { login: 'second-reviewer' },
              body: 'Thanks',
              state: 'APPROVED',
              submittedAt: '2026-08-09T12:00:00Z',
            },
            {
              id: 'PRR_5',
              author: { login: 'commenter' },
              body: 'First note',
              state: 'COMMENTED',
              submittedAt: '2026-08-09T09:00:00Z',
            },
            {
              id: 'PRR_6',
              author: { login: 'commenter' },
              body: 'Second note',
              state: 'COMMENTED',
              submittedAt: '2026-08-09T10:00:00Z',
            },
          ],
        })
      }
      if (args[0] === 'api' && args[1] === 'repos/Blueemi/harness') {
        return JSON.stringify({
          allow_merge_commit: false,
          allow_rebase_merge: true,
          allow_squash_merge: true,
          delete_branch_on_merge: true,
          permissions: { maintain: true },
        })
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        return JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  nodes: [
                    {
                      id: 'PRRT_1',
                      isResolved: false,
                      isOutdated: false,
                      path: 'src/example.ts',
                      line: 12,
                      originalLine: 12,
                      comments: {
                        nodes: [
                          {
                            id: 'PRRC_1',
                            databaseId: 22,
                            author: { login: 'reviewer' },
                            body: 'Could this be clearer?',
                            createdAt: '2026-08-09T11:30:00Z',
                            url: 'https://github.com/Blueemi/harness/pull/7#discussion_r22',
                          },
                        ],
                      },
                    },
                  ],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            },
          },
        })
      }
      if (args[0] === 'api' && args.includes('--method')) return ''
      if (args[0] === 'pr' && args[1] === 'edit') return ''
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      resolveProjects: async () => new Map([['blueemi/harness', '/work/harness']]),
    })

    const detail = await service.detail('Blueemi/harness', 7, ['/work/harness'])

    expect(detail).toMatchObject({
      relationship: 'authored',
      localProjectPath: '/work/harness',
      mergeStateStatus: 'CLEAN',
      changedFiles: 2,
      permissions: { canPush: true, canAdmin: false },
      mergeMethods: { merge: false, rebase: true, squash: true, deleteBranchOnMerge: true },
    })
    expect(detail.checks).toEqual([
      expect.objectContaining({ name: 'test', workflowName: 'Checks', state: 'success' }),
    ])
    expect(detail.reviewers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor: expect.objectContaining({ login: 'reviewer' }),
          state: 'APPROVED',
          submittedAt: '2026-08-09T11:00:00Z',
        }),
        expect.objectContaining({
          actor: expect.objectContaining({ login: 'second-reviewer' }),
          state: 'APPROVED',
        }),
        expect.objectContaining({
          actor: expect.objectContaining({ login: 'commenter' }),
          state: 'COMMENTED',
          submittedAt: '2026-08-09T10:00:00Z',
        }),
        expect.objectContaining({
          actor: expect.objectContaining({ login: 'pending-reviewer' }),
          state: 'REQUESTED',
        }),
      ]),
    )
    expect(detail.reviewThreads[0]).toMatchObject({
      path: 'src/example.ts',
      line: 12,
      resolved: false,
    })
    expect(detail.comments[0]?.viewerDidAuthor).toBe(true)
    expect(detail.comments[1]?.author).toEqual({ login: 'talbot', isBot: false })

    await service.action('Blueemi/harness', 7, {
      type: 'update_metadata',
      baseRefName: 'release',
      addReviewers: [],
      removeReviewers: [],
      addAssignees: [],
      removeAssignees: [],
      addLabels: [],
      removeLabels: [],
    })
    await service.detail('Blueemi/harness', 7, ['/work/harness'])

    expect(run.mock.calls.filter(([args]) => args[0] === 'pr' && args[1] === 'view')).toHaveLength(
      2,
    )
    expect(
      run.mock.calls.filter(([args]) => args[0] === 'api' && args[1] === 'repos/Blueemi/harness'),
    ).toHaveLength(1)
    expect(
      run.mock.calls.filter(([args]) => args[0] === 'api' && args[1] === 'graphql'),
    ).toHaveLength(2)
  })

  it('normalizes paged files and keeps comment bodies off the command line', async () => {
    const calls: Array<{ args: string[]; stdin?: string | undefined }> = []
    const run: GhRunner = async (args, options) => {
      calls.push({ args, stdin: options?.stdin })
      if (args.at(-1) === 'headRefOid,baseRefOid') return JSON.stringify(comparison)
      if (args[0] === 'api' && args[1]?.includes('/files?')) {
        return JSON.stringify([
          {
            sha: 'abc123',
            filename: 'src/example.ts',
            status: 'modified',
            additions: 4,
            deletions: 1,
            changes: 5,
            patch: '@@ -1 +1 @@\n-old\n+new',
            blob_url: 'https://github.com/Blueemi/harness/blob/abc/src/example.ts',
          },
        ])
      }
      return ''
    }
    const service = new PullRequestService({ run, installed: async () => true })

    const files = await service.files('Blueemi/harness', 7, comparison)
    expect(files).toMatchObject({
      page: 1,
      hasMore: false,
      files: [{ path: 'src/example.ts', additions: 4, deletions: 1 }],
    })

    const body = 'Body with spaces and `command-looking` text'
    await service.action('Blueemi/harness', 7, { type: 'comment', body })
    const commentCall = calls.at(-1)!
    expect(commentCall.args).toEqual([
      'api',
      '--method',
      'POST',
      'repos/Blueemi/harness/issues/7/comments',
      '--input',
      '-',
    ])
    expect(commentCall.stdin).toBe(JSON.stringify({ body }))
    expect(commentCall.args).not.toContain(body)
  })

  it('bounds retained pull-request payloads by recent use', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args.at(-1) === 'headRefOid,baseRefOid') return JSON.stringify(comparison)
      if (args[0] === 'api' && args[1]?.includes('/files?')) return '[]'
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    })
    const service = new PullRequestService({ run, installed: async () => true, now: () => 100 })

    for (let number = 1; number <= 13; number += 1) {
      await service.files('Blueemi/harness', number, comparison)
    }
    await service.files('Blueemi/harness', 13, comparison)
    expect(run).toHaveBeenCalledTimes(39)

    // The first large page is outside the 12-entry LRU window and reloads.
    await service.files('Blueemi/harness', 1, comparison)
    expect(run).toHaveBeenCalledTimes(42)
  })

  it('loads and caches repository metadata options while isolating unavailable sources', async () => {
    let labels = false
    const run = vi.fn<GhRunner>(async (args) => {
      const endpoint = args[1] ?? ''
      if (endpoint.includes('/collaborators?')) {
        return JSON.stringify([
          { login: 'reviewer', type: 'User' },
          { login: 'dependabot[bot]', type: 'Bot' },
        ])
      }
      if (endpoint.includes('/assignees?')) {
        return JSON.stringify([{ login: 'Blueemi', type: 'User' }])
      }
      if (endpoint.includes('/labels?')) {
        if (labels) return JSON.stringify([{ name: 'bug', color: 'd73a4a' }])
        throw new Error('labels unavailable')
      }
      if (endpoint.includes('/milestones?')) {
        return JSON.stringify([{ number: 3, title: 'M5 — Visual pass' }])
      }
      if (endpoint.includes('/branches?')) {
        return JSON.stringify([{ name: 'nightly' }, { name: 'main' }])
      }
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    })
    const service = new PullRequestService({ run, installed: async () => true, now: () => 100 })

    const first = await service.metadataOptions('Blueemi/harness')
    labels = true
    // The answer with a list missing is not kept: the next one asks again and has it.
    const second = await service.metadataOptions('Blueemi/harness')
    const third = await service.metadataOptions('Blueemi/harness')

    expect(first).toEqual({
      reviewers: [
        { login: 'dependabot[bot]', isBot: true },
        { login: 'reviewer', isBot: false },
      ],
      assignees: [{ login: 'Blueemi', isBot: false }],
      labels: [],
      milestones: [{ number: 3, title: 'M5 — Visual pass' }],
      baseBranches: ['main', 'nightly'],
      unavailable: ['labels'],
      truncated: false,
    })
    expect(second.unavailable).toEqual([])
    expect(second.labels.map((label) => label.name)).toEqual(['bug'])
    expect(third).toEqual(second)
    expect(run).toHaveBeenCalledTimes(10)
    expect(run.mock.calls[0]?.[0]).toEqual([
      'api',
      'repos/Blueemi/harness/collaborators?per_page=100&page=1',
    ])
  })

  it('stops reading metadata pages at the limit', async () => {
    const branchPages: number[] = []
    const run = vi.fn<GhRunner>(async (args) => {
      const endpoint = args[1] ?? ''
      if (endpoint.includes('/branches?')) {
        const page = Number(/[?&]page=(\d+)/.exec(endpoint)?.[1])
        branchPages.push(page)
        // A repository with thousands of branches: every page is full.
        return JSON.stringify(
          Array.from({ length: 100 }, (_, index) => ({
            name: `branch-${String(page).padStart(3, '0')}-${String(index).padStart(3, '0')}`,
          })),
        )
      }
      return '[]'
    })
    const service = new PullRequestService({ run, installed: async () => true, now: () => 100 })

    const options = await service.metadataOptions('Blueemi/harness')

    expect(branchPages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(options.baseBranches).toHaveLength(1_000)
    expect(options.truncated).toBe(true)
    expect(options.unavailable).toEqual([])
  })

  it('maps review, metadata, lifecycle, check, and merge actions to explicit gh operations', async () => {
    const calls: Array<{ args: string[]; stdin?: string | undefined }> = []
    const run: GhRunner = async (args, options) => {
      calls.push({ args, stdin: options?.stdin })
      if (args[0] === 'pr' && args[1] === 'checks') {
        return JSON.stringify([
          {
            bucket: 'fail',
            link: 'https://github.com/Blueemi/harness/actions/runs/88/job/1',
          },
          {
            bucket: 'pass',
            link: 'https://github.com/Blueemi/harness/actions/runs/99/job/2',
          },
        ])
      }
      if (args[0] === 'pr' && args[1] === 'view')
        return JSON.stringify({ id: 'PR_7', mergeStateStatus: 'BLOCKED' })
      return ''
    }
    const service = new PullRequestService({ run, installed: async () => true })
    const target = ['Blueemi/harness', 7] as const

    await service.action(...target, {
      type: 'review',
      verdict: 'request_changes',
      body: 'Please add coverage.',
      commitId: 'abc123',
    })
    await service.action(...target, {
      type: 'inline_comment',
      body: 'This branch is unreachable.',
      commitId: 'abc123',
      path: 'src/example.ts',
      line: 14,
      side: 'RIGHT',
    })
    await service.action(...target, {
      type: 'reply_to_review',
      commentId: 45,
      body: 'Fixed in the latest commit.',
    })
    await service.action(...target, {
      type: 'update_comment',
      kind: 'review',
      commentId: 45,
      body: 'Updated review comment.',
    })
    await service.action(...target, {
      type: 'delete_comment',
      kind: 'issue',
      commentId: 46,
    })
    await service.action(...target, {
      type: 'resolve_thread',
      threadId: 'PRRT_1',
      resolved: true,
    })
    await service.action(...target, {
      type: 'edit',
      title: 'Updated title',
      body: 'Updated body',
    })
    await service.action(...target, {
      type: 'update_metadata',
      baseRefName: 'release',
      addReviewers: ['reviewer'],
      removeReviewers: [],
      addAssignees: ['Blueemi'],
      removeAssignees: [],
      addLabels: ['feature'],
      removeLabels: ['needs-triage'],
      milestone: null,
    })
    await service.action(...target, { type: 'set_draft', draft: true })
    await service.action(...target, { type: 'close' })
    await service.action(...target, { type: 'reopen' })
    await service.action(...target, { type: 'update_branch', rebase: true })
    await service.action(...target, { type: 'rerun_checks', failedOnly: true })
    await service.action(...target, {
      type: 'merge',
      method: 'squash',
      deleteBranch: true,
      expectedHeadOid: 'abc123',
    })
    await service.action(...target, {
      type: 'enable_auto_merge',
      method: 'rebase',
      expectedHeadOid: 'abc123',
    })
    await service.action(...target, { type: 'disable_auto_merge' })

    const url = 'https://github.com/Blueemi/harness/pull/7'
    expect(calls).toContainEqual({
      args: ['api', '--method', 'POST', 'repos/Blueemi/harness/pulls/7/reviews', '--input', '-'],
      stdin: JSON.stringify({
        event: 'REQUEST_CHANGES',
        body: 'Please add coverage.',
        commit_id: 'abc123',
      }),
    })
    expect(calls).toContainEqual({
      args: ['api', '--method', 'POST', 'repos/Blueemi/harness/pulls/7/comments', '--input', '-'],
      stdin: JSON.stringify({
        body: 'This branch is unreachable.',
        commit_id: 'abc123',
        path: 'src/example.ts',
        line: 14,
        side: 'RIGHT',
      }),
    })
    expect(calls).toContainEqual({
      args: [
        'api',
        '--method',
        'POST',
        'repos/Blueemi/harness/pulls/7/comments/45/replies',
        '--input',
        '-',
      ],
      stdin: JSON.stringify({ body: 'Fixed in the latest commit.' }),
    })
    expect(calls).toContainEqual({
      args: [
        'pr',
        'edit',
        url,
        '--base',
        'release',
        '--add-reviewer',
        'reviewer',
        '--add-assignee',
        'Blueemi',
        '--add-label',
        'feature',
        '--remove-label',
        'needs-triage',
        '--remove-milestone',
      ],
      stdin: undefined,
    })
    expect(calls).toContainEqual({
      args: ['run', 'rerun', '88', '--repo', 'Blueemi/harness', '--failed'],
      stdin: undefined,
    })
    expect(calls).not.toContainEqual(
      expect.objectContaining({ args: expect.arrayContaining(['99']) }),
    )
    expect(calls).toContainEqual({
      args: ['pr', 'merge', url, '--squash', '--match-head-commit', 'abc123', '--delete-branch'],
      stdin: undefined,
    })
    // Never `gh pr merge --auto`, which merges at once when nothing is required.
    expect(calls.some(({ args }) => args.includes('--auto'))).toBe(false)
    expect(calls).toContainEqual({
      args: [
        'api',
        'graphql',
        '-f',
        expect.stringContaining('enablePullRequestAutoMerge('),
        '-f',
        'id=PR_7',
        '-f',
        'method=REBASE',
        '-f',
        'head=abc123',
      ],
      stdin: undefined,
    })
    expect(calls).toContainEqual({
      args: ['pr', 'merge', url, '--disable-auto'],
      stdin: undefined,
    })
  })

  it.each(['approve', 'comment', 'request_changes'] as const)(
    'binds a %s review to the inspected commit through the API',
    async (verdict) => {
      const run = vi.fn<GhRunner>(async () => '')
      const service = new PullRequestService({ run })
      await service.action('Blueemi/harness', 7, {
        type: 'review',
        verdict,
        body: '',
        commitId: 'reviewed-head',
      })
      expect(run).toHaveBeenCalledWith(
        ['api', '--method', 'POST', 'repos/Blueemi/harness/pulls/7/reviews', '--input', '-'],
        {
          stdin: JSON.stringify({
            event:
              verdict === 'approve'
                ? 'APPROVE'
                : verdict === 'comment'
                  ? 'COMMENT'
                  : 'REQUEST_CHANGES',
            body: '',
            commit_id: 'reviewed-head',
          }),
        },
      )
    },
  )

  it.each(['merge', 'enable_auto_merge'] as const)(
    'explains a moved head without retrying %s',
    async (type) => {
      const writes: string[][] = []
      const run = vi.fn<GhRunner>(async (args) => {
        if (args[1] === 'view') return JSON.stringify({ id: 'PR_7', mergeStateStatus: 'BLOCKED' })
        writes.push(args)
        throw new Error('the head of pull request #7 does not match abc123')
      })
      const service = new PullRequestService({ run })
      await expect(
        service.action('Blueemi/harness', 7, {
          type,
          method: 'squash',
          expectedHeadOid: 'abc123',
          deleteBranch: false,
        }),
      ).rejects.toThrow('Review the latest commits before merging')
      expect(writes).toHaveLength(1)
      expect(writes[0]!.join(' ')).toContain('abc123')
    },
  )

  it.each(['CLEAN', 'HAS_HOOKS', 'UNSTABLE'])(
    'never turns "merge when ready" into a merge while GitHub would merge now (%s)',
    async (mergeStateStatus) => {
      const run = vi.fn<GhRunner>(async () => JSON.stringify({ id: 'PR_7', mergeStateStatus }))
      const service = new PullRequestService({ run })
      await expect(
        service.action('Blueemi/harness', 7, {
          type: 'enable_auto_merge',
          method: 'squash',
          expectedHeadOid: 'abc123',
        }),
      ).rejects.toThrow('It can be merged now')
      // Only the read: nothing was sent that could merge or change it.
      expect(run.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([['pr', 'view']])
    },
  )

  it.each([
    ['MERGED', 'Pull request merged', 'MERGED'],
    ['OPEN', 'Added to the merge queue', 'OPEN'],
    [undefined, 'Sent to GitHub to merge', 'OPEN'],
  ])('says a pull request is merged only once GitHub does (%s)', async (now, message, listed) => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[0] === 'search') return JSON.stringify([searchItem(authored)])
      if (isMergeStateRead(args)) return mergeStatePage(args, 'CLEAN')
      if (args[1] === 'graphql') return searchPage([authored])
      if (args[1] === 'view') {
        if (now) return JSON.stringify({ state: now })
        throw new Error('HTTP 502')
      }
      return ''
    })
    const service = new PullRequestService({
      run,
      installed: async () => true,
      resolveProjects: async () => new Map(),
    })
    await service.list([])
    // gh exits 0 as well when the base has a merge queue and it was only added to that.
    expect(
      await service.action('Blueemi/harness', 7, {
        type: 'merge',
        method: 'squash',
        expectedHeadOid: 'abc123',
        deleteBranch: false,
      }),
    ).toEqual({ message })
    const item = (await service.list([])).items.find(({ number }) => number === 7)
    expect(item?.state).toBe(listed)
  })

  it.each([
    ['Pull request Pull request is in clean status', 'It can be merged now'],
    ['Auto merge is not allowed for this repository', 'Allow auto-merge'],
  ])('says why GitHub did not take an auto-merge: %s', async (said, words) => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'view') return JSON.stringify({ id: 'PR_7', mergeStateStatus: 'UNKNOWN' })
      throw new Error(`gh: ${said}`)
    })
    await expect(
      new PullRequestService({ run }).action('Blueemi/harness', 7, {
        type: 'enable_auto_merge',
        method: 'merge',
        expectedHeadOid: 'abc123',
      }),
    ).rejects.toThrow(words)
  })

  it.each<[string, PullRequestAction, GhError, string]>([
    [
      'the reasons in its answer',
      { type: 'reopen' },
      new GhError(
        'gh: Validation Failed (HTTP 422)',
        'gh: Validation Failed (HTTP 422)\n',
        JSON.stringify({
          message: 'Validation Failed',
          errors: [
            {
              resource: 'PullRequest',
              code: 'custom',
              message: 'state cannot be changed. The fix branch has been deleted.',
            },
          ],
        }),
      ),
      'State cannot be changed. The fix branch has been deleted.',
    ],
    [
      'a reason that is only words',
      { type: 'review', verdict: 'approve', body: '', commitId: 'abc123' },
      new GhError(
        'gh: Unprocessable Entity (HTTP 422)',
        'gh: Unprocessable Entity (HTTP 422)\n',
        JSON.stringify({
          message: 'Unprocessable Entity',
          errors: ['Can not approve your own pull request'],
        }),
      ),
      'Can not approve your own pull request.',
    ],
    [
      'the headline where that is all there is',
      { type: 'comment', body: 'Hello' },
      new GhError(
        'gh: Not Found (HTTP 404)',
        'gh: Not Found (HTTP 404)\n',
        '{"message":"Not Found"}',
      ),
      'Not Found (HTTP 404)',
    ],
    [
      'what gh says itself, without its marks',
      { type: 'merge', method: 'squash', expectedHeadOid: 'abc123', deleteBranch: false },
      new GhError(
        'X Pull request owner/app#7 is not mergeable: the base branch policy prohibits the merge.',
        '',
      ),
      'Pull request owner/app#7 is not mergeable: the base branch policy prohibits the merge.',
    ],
    [
      'nor the name of its call',
      { type: 'set_draft', draft: true },
      new GhError(
        'GraphQL: Draft pull requests are not supported here (convertPullRequestToDraft)',
        '',
      ),
      'Draft pull requests are not supported here',
    ],
    [
      'conflicts in the way of an update',
      { type: 'update_branch', rebase: false },
      new GhError('X Cannot update PR branch due to conflicts', ''),
      'Resolve its conflicts with the base branch first.',
    ],
  ])('says why GitHub refused: %s', async (_name, action, error, words) => {
    const run = vi.fn<GhRunner>(async () => {
      throw error
    })
    await expect(
      new PullRequestService({ run }).action('Blueemi/harness', 7, action),
    ).rejects.toThrow(new Error(words))
  })

  it.each([
    ['✓ PR branch updated\n', 'Base branch merged into pull request'],
    ['✓ PR branch already up-to-date\n', 'Its branch is up to date already'],
  ])('says whether there was anything to update a branch with: %s', async (said, message) => {
    const run = vi.fn<GhRunner>(async () => said)
    expect(
      await new PullRequestService({ run }).action('Blueemi/harness', 7, {
        type: 'update_branch',
        rebase: false,
      }),
    ).toEqual({ message })
  })

  it('restarts only the runs that have finished when every check is rerun', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[0] === 'pr' && args[1] === 'checks')
        return JSON.stringify([
          { bucket: 'fail', link: 'https://github.com/Blueemi/harness/actions/runs/88/job/1' },
          { bucket: 'pass', link: 'https://github.com/Blueemi/harness/actions/runs/77/job/2' },
          { bucket: 'pending', link: 'https://github.com/Blueemi/harness/actions/runs/77/job/3' },
          { bucket: 'pass', link: 'https://github.com/Blueemi/harness/actions/runs/99/job/4' },
        ])
      return ''
    })
    const service = new PullRequestService({ run, installed: async () => true })

    await service.action('Blueemi/harness', 7, { type: 'rerun_checks', failedOnly: false })

    // GitHub refuses to restart run 77 while one of its jobs still runs.
    expect(run.mock.calls.map(([args]) => args).filter((args) => args[0] === 'run')).toEqual([
      ['run', 'rerun', '88', '--repo', 'Blueemi/harness'],
      ['run', 'rerun', '99', '--repo', 'Blueemi/harness'],
    ])
  })

  it('reloads the checks after a restart that failed for one of the runs', async () => {
    let views = 0
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[1] === 'view') {
        views += 1
        return JSON.stringify({
          ...authored,
          comments: [],
          createdAt: authored.updatedAt,
          headRefOid: 'head',
          baseRefOid: 'base',
        })
      }
      if (args[0] === 'pr' && args[1] === 'checks')
        return JSON.stringify([
          { bucket: 'fail', link: 'https://github.com/Blueemi/harness/actions/runs/88/job/1' },
          { bucket: 'fail', link: 'https://github.com/Blueemi/harness/actions/runs/99/job/2' },
        ])
      if (args[0] === 'run' && args[2] === '99') throw new Error('run 99 cannot be rerun')
      return '{}'
    })
    const service = new PullRequestService({ run, installed: async () => true })
    await service.detail('Blueemi/harness', 7, [])

    await expect(
      service.action('Blueemi/harness', 7, { type: 'rerun_checks', failedOnly: true }),
    ).rejects.toThrow('run 99 cannot be rerun')

    expect(run.mock.calls.map(([args]) => args)).toContainEqual([
      'run',
      'rerun',
      '88',
      '--repo',
      'Blueemi/harness',
      '--failed',
    ])
    // Run 88 did restart, so the cached detail with its old check states is gone.
    await service.detail('Blueemi/harness', 7, [])
    expect(views).toBe(2)
  })

  it('invalidates all comparison pages and fences old file reads after a base change', async () => {
    let finishOld!: (value: string) => void
    let filesCalls = 0
    const run = vi.fn<GhRunner>(async (args) => {
      if (args.at(-1) === 'headRefOid,baseRefOid') return JSON.stringify(comparison)
      if (args[1]?.includes('/files?')) {
        filesCalls += 1
        if (filesCalls === 3)
          return new Promise<string>((resolve) => {
            finishOld = resolve
          })
        return '[]'
      }
      return ''
    })
    const service = new PullRequestService({ run })
    await service.files('Blueemi/harness', 7, comparison, 1)
    await service.files('Blueemi/harness', 7, comparison, 2)
    const old = service.files('Blueemi/harness', 7, comparison, 3)
    const rejected = expect(old).rejects.toThrow('comparison changed')
    await vi.waitFor(() => expect(filesCalls).toBe(3))
    await service.action('Blueemi/harness', 7, {
      type: 'update_metadata',
      baseRefName: 'release',
      addReviewers: [],
      removeReviewers: [],
      addAssignees: [],
      removeAssignees: [],
      addLabels: [],
      removeLabels: [],
    })
    await service.files('Blueemi/harness', 7, comparison, 1)
    await service.files('Blueemi/harness', 7, comparison, 2)
    await service.files('Blueemi/harness', 7, comparison, 3)
    finishOld('[]')
    await rejected
    await service.files('Blueemi/harness', 7, comparison, 3)
    expect(filesCalls).toBe(6)
  })

  it('invalidates cached and in-flight file pages when fresh detail observes a new head', async () => {
    let head = 'head-a'
    let finishOld!: (value: string) => void
    let filesCalls = 0
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[1] === 'view')
        return JSON.stringify({
          ...authored,
          comments: [],
          createdAt: authored.updatedAt,
          headRefOid: head,
          baseRefOid: 'base',
        })
      if (args[1]?.includes('/files?')) {
        filesCalls += 1
        if (filesCalls === 2)
          return new Promise<string>((resolve) => {
            finishOld = resolve
          })
        return '[]'
      }
      return '{}'
    })
    const service = new PullRequestService({ run, installed: async () => true })
    await service.detail('Blueemi/harness', 7, [])
    await service.files('Blueemi/harness', 7, { ...comparison, headRefOid: head })
    const old = service.files('Blueemi/harness', 7, { ...comparison, headRefOid: head }, 2)
    const rejected = expect(old).rejects.toThrow('comparison changed')
    await vi.waitFor(() => expect(filesCalls).toBe(2))
    head = 'head-b'
    expect((await service.detail('Blueemi/harness', 7, [], true)).headRefOid).toBe('head-b')
    await service.files('Blueemi/harness', 7, { ...comparison, headRefOid: head })
    finishOld('[]')
    await rejected
    await service.files('Blueemi/harness', 7, { ...comparison, headRefOid: head }, 2)
    expect(filesCalls).toBe(4)
  })

  it('keeps cached and in-flight file pages when fresh detail observes the same comparison', async () => {
    let finishPage!: () => void
    let filesCalls = 0
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[1] === 'view')
        return JSON.stringify({
          ...authored,
          comments: [],
          createdAt: authored.updatedAt,
          ...comparison,
        })
      if (args[1]?.includes('/files?')) {
        filesCalls += 1
        if (filesCalls === 2)
          return new Promise<string>((resolve) => {
            finishPage = () => resolve('[]')
          })
        return '[]'
      }
      return '{}'
    })
    const service = new PullRequestService({ run, installed: async () => true })
    await service.detail('Blueemi/harness', 7, [])
    await service.files('Blueemi/harness', 7, comparison)
    const page2 = service.files('Blueemi/harness', 7, comparison, 2)
    await vi.waitFor(() => expect(filesCalls).toBe(2))
    expect((await service.detail('Blueemi/harness', 7, [], true)).headRefOid).toBe(
      comparison.headRefOid,
    )
    finishPage()
    await expect(page2).resolves.toMatchObject({ page: 2 })
    await service.files('Blueemi/harness', 7, comparison)
    expect(filesCalls).toBe(2)
  })

  it('never reports a check with a conclusion as still in progress', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[1] === 'view')
        return JSON.stringify({
          ...authored,
          comments: [],
          createdAt: authored.updatedAt,
          ...comparison,
          statusCheckRollup: [
            {
              __typename: 'CheckRun',
              name: 'yaml',
              status: 'COMPLETED',
              conclusion: 'STARTUP_FAILURE',
            },
            { __typename: 'CheckRun', name: 'future', status: 'COMPLETED', conclusion: 'NEW_KIND' },
            { __typename: 'CheckRun', name: 'running', status: 'IN_PROGRESS', conclusion: null },
          ],
        })
      return '{}'
    })
    const service = new PullRequestService({ run, installed: async () => true })
    const detail = await service.detail('Blueemi/harness', 7, [])
    expect(detail.checks.map((check) => [check.name, check.state])).toEqual([
      ['yaml', 'failure'],
      ['future', 'neutral'],
      ['running', 'pending'],
    ])
  })

  it('asks again within seconds while GitHub works out whether it can merge', async () => {
    let now = 1_000
    let views = 0
    let mergeable = 'UNKNOWN'
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[1] !== 'view') return '{}'
      views += 1
      return JSON.stringify({
        ...authored,
        mergeable,
        comments: [],
        createdAt: authored.updatedAt,
        headRefOid: 'head-a',
        baseRefOid: 'base',
      })
    })
    const service = new PullRequestService({ run, installed: async () => true, now: () => now })
    const read = async () => (await service.detail('Blueemi/harness', 7, [])).mergeable
    expect(await read()).toBe('UNKNOWN')
    mergeable = 'MERGEABLE'
    now += 2_000
    expect(await read()).toBe('UNKNOWN')
    now += 2_000
    expect(await read()).toBe('MERGEABLE')
    now += 10_000
    await read()
    expect(views).toBe(2)
  })

  it('starts a fresh detail read after a change instead of joining or caching an older one', async () => {
    let title = 'Old title'
    let finishOld!: () => void
    let views = 0
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[1] === 'view') {
        views += 1
        const value = JSON.stringify({
          ...authored,
          title,
          comments: [],
          createdAt: authored.updatedAt,
          headRefOid: 'head-a',
          baseRefOid: 'base',
        })
        if (views === 1)
          return new Promise<string>((resolve) => {
            finishOld = () => resolve(value)
          })
        return value
      }
      return '{}'
    })
    const service = new PullRequestService({ run, installed: async () => true })
    const old = service.detail('Blueemi/harness', 7, [], true)
    const rejected = expect(old).rejects.toThrow('changed while loading')
    await vi.waitFor(() => expect(views).toBe(1))
    await service.action('Blueemi/harness', 7, { type: 'edit', title: 'New title' })
    title = 'New title'
    const fresh = service.detail('Blueemi/harness', 7, [])
    finishOld()
    await rejected
    expect((await fresh).title).toBe('New title')
    expect((await service.detail('Blueemi/harness', 7, [])).title).toBe('New title')
    expect(views).toBe(2)
  })

  it('reads a pull request again after a refused action, not the answer it had before', async () => {
    let head = 'head-a'
    let views = 0
    let hold: Promise<void> | undefined
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[1] === 'merge') throw new Error('the head of pull request #7 does not match head-a')
      if (args[1] === 'view') {
        views += 1
        const value = JSON.stringify({
          ...authored,
          comments: [],
          createdAt: authored.updatedAt,
          headRefOid: head,
          baseRefOid: 'base',
        })
        await hold
        return value
      }
      return '{}'
    })
    const service = new PullRequestService({ run, installed: async () => true, now: () => 100 })
    const read = async (refresh = false) =>
      (await service.detail('Blueemi/harness', 7, [], refresh)).headRefOid
    const merge = () =>
      expect(
        service.action('Blueemi/harness', 7, {
          type: 'merge',
          method: 'squash',
          expectedHeadOid: 'head-a',
          deleteBranch: false,
        }),
      ).rejects.toThrow('Review the latest commits before merging')

    expect(await read()).toBe('head-a')
    head = 'head-b'
    await merge()
    // The page asks twice at once: past the cache, and as each of its own reads does.
    expect(await Promise.all([read(true), read()])).toEqual(['head-b', 'head-b'])
    expect(views).toBe(2)

    // One that was on its way when it was refused has the old commit too.
    let finish!: () => void
    hold = new Promise((resolve) => (finish = resolve))
    const late = expect(read(true)).rejects.toThrow('changed while loading')
    await vi.waitFor(() => expect(views).toBe(3))
    head = 'head-c'
    await merge()
    const now = read()
    finish()
    await late
    expect(await now).toBe('head-c')
  })

  it('keeps detail honest about pending reviews, teams, long threads, and failed reads', async () => {
    let threadsFail = true
    let repositoryFails = false
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'Blueemi' })
      if (args[1] === 'view')
        return JSON.stringify({
          ...authored,
          comments: [],
          createdAt: authored.updatedAt,
          headRefOid: 'head-a',
          baseRefOid: 'base',
          reviewRequests: [{ __typename: 'Team', name: 'Design', slug: 'acme/design' }],
          reviews: [
            {
              id: 'PRR_pending',
              author: { login: 'Blueemi' },
              state: 'PENDING',
              submittedAt: null,
            },
          ],
        })
      if (args[1] === 'repos/Blueemi/harness') {
        if (repositoryFails) throw new Error('repository unavailable')
        return '{}'
      }
      if (args[1] === 'graphql') {
        if (threadsFail) throw new Error('graphql unavailable')
        return JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  nodes: [
                    {
                      id: 'PRRT_1',
                      path: 'src/example.ts',
                      comments: {
                        totalCount: 101,
                        nodes: [
                          {
                            id: 'PRRC_1',
                            // GitHub can leave this out; the anchor in the URL carries it too.
                            databaseId: null,
                            author: { login: 'reviewer' },
                            body: 'First',
                            createdAt: '2026-08-09T11:30:00Z',
                            url: 'https://github.com/Blueemi/harness/pull/7#discussion_r1',
                          },
                        ],
                      },
                    },
                  ],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            },
          },
        })
      }
      return ''
    })
    const service = new PullRequestService({ run, installed: async () => true, now: () => 100 })

    const failed = await service.detail('Blueemi/harness', 7, [])
    expect(failed.reviews).toEqual([])
    expect(failed.requestedReviewers).toEqual([{ login: 'acme/design', isBot: false }])
    expect(failed.reviewThreadsUnavailable).toBe(true)

    threadsFail = false
    const loaded = await service.detail('Blueemi/harness', 7, [])
    expect(loaded.reviewThreadsUnavailable).toBeUndefined()
    expect(loaded.reviewThreads[0]?.commentsTruncated).toBe(true)
    expect(loaded.reviewThreads[0]?.comments[0]?.databaseId).toBe(1)

    repositoryFails = true
    await expect(service.detail('Blueemi/harness', 7, [], true)).rejects.toThrow(
      'repository unavailable',
    )

    await service.action('Blueemi/harness', 7, {
      type: 'update_metadata',
      addReviewers: [],
      removeReviewers: ['acme/design', 'reviewer'],
      addAssignees: [],
      removeAssignees: [],
      addLabels: [],
      removeLabels: [],
    })
    expect(run).toHaveBeenLastCalledWith(
      [
        'api',
        '--method',
        'DELETE',
        'repos/Blueemi/harness/pulls/7/requested_reviewers',
        '--input',
        '-',
      ],
      { stdin: JSON.stringify({ reviewers: ['reviewer'], team_reviewers: ['design'] }) },
    )
  })

  it('keeps base branches that differ only by case', async () => {
    const run = vi.fn<GhRunner>(async (args) => {
      if (args[1]?.includes('/branches?')) {
        return JSON.stringify([{ name: 'release' }, { name: 'Release' }])
      }
      return '[]'
    })
    const service = new PullRequestService({ run, installed: async () => true, now: () => 100 })
    const options = await service.metadataOptions('Blueemi/harness')
    expect(options.baseBranches).toHaveLength(2)
    expect(options.baseBranches).toEqual(expect.arrayContaining(['release', 'Release']))
  })

  it('uses one direct API request for single-picker metadata changes', async () => {
    const calls: Array<{ args: string[]; stdin?: string | undefined }> = []
    const run: GhRunner = async (args, options) => {
      calls.push({ args, stdin: options?.stdin })
      return ''
    }
    const service = new PullRequestService({ run, installed: async () => true })
    const unchanged = {
      addReviewers: [],
      removeReviewers: [],
      addAssignees: [],
      removeAssignees: [],
      addLabels: [],
      removeLabels: [],
    }

    await service.action('Blueemi/harness', 7, {
      type: 'update_metadata',
      ...unchanged,
      addReviewers: ['reviewer'],
    })
    await service.action('Blueemi/harness', 7, {
      type: 'update_metadata',
      ...unchanged,
      removeAssignees: ['Blueemi'],
    })
    await service.action('Blueemi/harness', 7, {
      type: 'update_metadata',
      ...unchanged,
      removeLabels: ['needs triage'],
    })

    expect(calls).toEqual([
      {
        args: [
          'api',
          '--method',
          'POST',
          'repos/Blueemi/harness/pulls/7/requested_reviewers',
          '--input',
          '-',
        ],
        stdin: JSON.stringify({ reviewers: ['reviewer'] }),
      },
      {
        args: [
          'api',
          '--method',
          'DELETE',
          'repos/Blueemi/harness/issues/7/assignees',
          '--input',
          '-',
        ],
        stdin: JSON.stringify({ assignees: ['Blueemi'] }),
      },
      {
        args: ['api', '--method', 'DELETE', 'repos/Blueemi/harness/issues/7/labels/needs%20triage'],
        stdin: undefined,
      },
    ])
  })
})

describe('githubRepositoryFromRemote', () => {
  it.each([
    ['git@github.com:Blueemi/harness.git', 'Blueemi/harness'],
    ['https://github.com/Blueemi/harness.git', 'Blueemi/harness'],
    ['ssh://git@github.com/Blueemi/harness.git', 'Blueemi/harness'],
  ])('reads %s', (remote, expected) => {
    expect(githubRepositoryFromRemote(remote)).toBe(expected)
  })

  it('ignores non-GitHub and malformed remotes', () => {
    expect(githubRepositoryFromRemote('https://gitlab.com/Blueemi/harness.git')).toBeUndefined()
    expect(githubRepositoryFromRemote('not a remote')).toBeUndefined()
  })
})

function pullRequest(input: {
  id: string
  number: number
  title: string
  repository: string
  updatedAt: string
  state?: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft?: boolean
}) {
  return {
    id: input.id,
    number: input.number,
    title: input.title,
    url: `https://github.com/${input.repository}/pull/${input.number}`,
    state: input.state ?? 'OPEN',
    isDraft: input.isDraft ?? false,
    updatedAt: input.updatedAt,
    additions: 12,
    deletions: 3,
    comments: { totalCount: 2 },
    author: { login: 'Blueemi' },
    repository: { nameWithOwner: input.repository },
    headRefName: 'feature/change',
    baseRefName: 'main',
    reviewDecision: null,
  }
}

function isMergeStateRead(args: string[]): boolean {
  return args.some((argument) => argument.startsWith('query=query($ids:'))
}

function mergeStatePage(args: string[], mergeStateStatus: string): string {
  const nodes = args.flatMap((argument) =>
    argument.startsWith('ids[]=')
      ? [{ id: argument.slice('ids[]='.length), mergeStateStatus }]
      : [],
  )
  return JSON.stringify({ data: { nodes } })
}

function searchPage(
  nodes: unknown[],
  pageInfo: { hasNextPage: boolean; endCursor: string | null } = {
    hasNextPage: false,
    endCursor: null,
  },
): string {
  return JSON.stringify({ data: { search: { nodes, pageInfo } } })
}

function searchItem(item: ReturnType<typeof pullRequest>) {
  return {
    author: item.author,
    commentsCount: item.comments.totalCount,
    id: item.id,
    isDraft: item.isDraft,
    number: item.number,
    repository: item.repository,
    state: item.state.toLowerCase(),
    title: item.title,
    updatedAt: item.updatedAt,
    url: item.url,
  }
}

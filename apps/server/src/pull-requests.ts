import type {
  JsonValue,
  PullRequestAccount,
  PullRequestAction,
  PullRequestActionResult,
  PullRequestComment,
  PullRequestDetail,
  PullRequestFile,
  PullRequestFilesResult,
  PullRequestListItem,
  PullRequestListResult,
  PullRequestMetadataOptions,
  PullRequestReview,
  PullRequestReviewState,
  PullRequestReviewThread,
  PullRequestReviewer,
} from '@harness/contracts'
import { isInstalled, spawnCli } from '@harness/proc/cli'
import { gitGuardEnvironment, runGit } from '@harness/proc/git'
import { killTree } from '@harness/proc/kill'
import { z } from 'zod'
import { PullRequestImageService } from './pull-request-images.js'

const DETAIL_TTL_MS = 15_000
/** GitHub is still working out whether it can merge: seconds later it knows. */
const DETAIL_UNSETTLED_TTL_MS = 3_000
const FILES_TTL_MS = 60_000
const ACCOUNT_TTL_MS = 60_000
const PROJECTS_TTL_MS = 60_000
const REPOSITORY_TTL_MS = 5 * 60_000
const REVIEW_THREADS_TTL_MS = 30_000
const METADATA_OPTIONS_TTL_MS = 5 * 60_000
const SEARCH_LIMIT = 1_000
// GitHub's edge answers 502 when a request runs past about ten seconds. One
// search page of 52 open pull requests did, so the open searches ask for 20.
const SEARCH_PAGE_SIZE = 20
// A page that still times out is asked for again in this smaller size.
const SEARCH_RETRY_PAGE_SIZE = 5
const METADATA_OPTIONS_LIMIT = 1_000
/** The `per_page` every metadata endpoint asks for. */
const METADATA_PAGE_SIZE = 100
const FILES_PAGE_SIZE = 30
const REVIEW_THREAD_LIMIT = 500
const DEFAULT_OUTPUT_LIMIT = 32 * 1024 * 1024
const DETAIL_CACHE_LIMIT = 16
const FILES_CACHE_LIMIT = 12
const METADATA_OPTIONS_CACHE_LIMIT = 8
const REPOSITORY_CACHE_LIMIT = 64
const REVIEW_THREADS_CACHE_LIMIT = 16
const PULL_REQUEST_TEXT_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' })

export type GitHubSetupAction = 'install' | 'login'

/** Fixed server-owned commands keep PR setup interactive without exposing a shell RPC. */
export function githubSetupCommand(
  action: GitHubSetupAction,
  platform: NodeJS.Platform = process.platform,
): string {
  if (action === 'login') return 'gh auth login'
  if (platform === 'darwin') return 'brew install gh'
  if (platform === 'win32') return 'winget install --id GitHub.cli'
  throw new Error('GitHub CLI installation is not scripted on this platform')
}

type GhRunOptions = {
  /** The folder of the user's gh works in, for a command that changes one. */
  cwd?: string
  stdin?: string
  timeoutMs?: number
  maxBytes?: number
  encoding?: 'utf8' | 'base64'
}

export type GhRunner = (args: string[], options?: GhRunOptions) => Promise<string>

/** gh gave up. The message is the first thing it said; git's own reason can come further down. */
export class GhError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
    /** GitHub's own answer, for `gh api`. */
    readonly stdout = '',
  ) {
    super(message)
  }
}

type Cache<T> = {
  expiresAt: number
  value: T
}

function readCache<T>(cache: Map<string, Cache<T>>, key: string, now: number): T | undefined {
  const entry = cache.get(key)
  if (!entry) return undefined
  if (entry.expiresAt <= now) {
    cache.delete(key)
    return undefined
  }
  // Map insertion order is the LRU order. A hit becomes the newest entry.
  cache.delete(key)
  cache.set(key, entry)
  return entry.value
}

function writeCache<T>(
  cache: Map<string, Cache<T>>,
  key: string,
  entry: Cache<T>,
  limit: number,
  now: number,
): void {
  cache.delete(key)
  cache.set(key, entry)
  for (const [cachedKey, cached] of cache) {
    if (cached.expiresAt <= now) cache.delete(cachedKey)
  }
  while (cache.size > limit) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

type MetadataSource<T> = {
  items: T[]
  truncated: boolean
  unavailable: boolean
}

type ReviewThreadsResult = {
  threads: ParsedRawReviewThread[]
  truncated: boolean
  unavailable?: true
}

type ApiMutation = {
  method: 'POST' | 'PATCH' | 'DELETE'
  endpoint: string
  input?: Record<string, JsonValue>
}

type UpdateMetadataAction = Extract<PullRequestAction, { type: 'update_metadata' }>

type PullRequestSearch = 'authored' | 'review-requested' | 'reviewed'

const RawActorSchema = z.object({
  login: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  slug: z.string().nullable().optional(),
  is_bot: z.boolean().optional(),
  type: z.string().optional(),
  __typename: z.string().optional(),
})
const RawMetadataLabelSchema = z.object({
  name: z.string().optional(),
  color: z.string().optional(),
  description: z.string().nullable().optional(),
})
const RawMetadataMilestoneSchema = z.object({
  number: z.number().optional(),
  title: z.string().optional(),
})
const RawMetadataBranchSchema = z.object({ name: z.string().optional() })
export const RawCheckSchema = z.object({
  __typename: z.enum(['CheckRun', 'StatusContext']).optional(),
  name: z.string().optional(),
  context: z.string().optional(),
  workflowName: z.string().optional(),
  status: z.string().optional(),
  conclusion: z.string().nullable().optional(),
  state: z.string().optional(),
  detailsUrl: z.string().optional(),
  targetUrl: z.string().optional(),
  startedAt: z.string().nullable().optional(),
  completedAt: z.string().nullable().optional(),
})
const RawCommentSchema = z.object({
  id: z.string().optional(),
  databaseId: z.number().nullable().optional(),
  author: RawActorSchema.nullable().optional(),
  body: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().nullable().optional(),
  url: z.string().optional(),
})
const RawReviewSchema = z.object({
  id: z.string().optional(),
  author: RawActorSchema.nullable().optional(),
  body: z.string().optional(),
  state: z.string().optional(),
  submittedAt: z.string().nullable().optional(),
})
const RawSearchNodeSchema = z.object({
  id: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.string(),
  isDraft: z.boolean(),
  updatedAt: z.string(),
  additions: z.number(),
  deletions: z.number(),
  comments: z.object({ totalCount: z.number().optional() }).optional(),
  author: RawActorSchema.nullable().optional(),
  repository: z.object({ nameWithOwner: z.string().optional() }).optional(),
  headRefName: z.string().optional(),
  baseRefName: z.string().optional(),
  reviewDecision: z.string().nullable().optional(),
  mergeStateStatus: z.string().nullable().optional(),
})
const RawSearchCliItemSchema = z.object({
  id: z.string().optional(),
  number: z.number().optional(),
  title: z.string().optional(),
  url: z.string().optional(),
  state: z.string().optional(),
  isDraft: z.boolean().optional(),
  updatedAt: z.string().optional(),
  commentsCount: z.number().optional(),
  author: RawActorSchema.nullable().optional(),
  repository: z.object({ nameWithOwner: z.string().optional() }).optional(),
})
const RawSearchPageSchema = z.object({
  data: z
    .object({
      search: z
        .object({
          nodes: z.array(RawSearchNodeSchema.nullable()).optional(),
          pageInfo: z
            .object({
              hasNextPage: z.boolean().optional(),
              endCursor: z.string().nullable().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
})
const RawMergeStatesSchema = z.object({
  data: z
    .object({
      nodes: z
        .array(
          z
            .object({
              id: z.string().optional(),
              mergeStateStatus: z.string().nullable().optional(),
            })
            .nullable(),
        )
        .optional(),
    })
    .optional(),
})
const RawPullRequestSchema = RawSearchNodeSchema.omit({ comments: true }).extend({
  body: z.string().optional(),
  createdAt: z.string().optional(),
  closedAt: z.string().nullable().optional(),
  mergedAt: z.string().nullable().optional(),
  headRefOid: z.string().optional(),
  baseRefOid: z.string().optional(),
  changedFiles: z.number().optional(),
  mergeable: z.string().optional(),
  maintainerCanModify: z.boolean().optional(),
  autoMergeRequest: z
    .object({
      mergeMethod: z.string().optional(),
      enabledAt: z.string().nullable().optional(),
      enabledBy: RawActorSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  reviewRequests: z.array(RawActorSchema).optional(),
  assignees: z.array(RawActorSchema).optional(),
  labels: z
    .array(z.object({ name: z.string().optional(), color: z.string().optional() }))
    .optional(),
  milestone: z.object({ title: z.string().optional() }).nullable().optional(),
  statusCheckRollup: z.array(RawCheckSchema).optional(),
  comments: z.array(RawCommentSchema).optional(),
  reviews: z.array(RawReviewSchema).optional(),
})
const RawReviewThreadSchema = z.object({
  id: z.string().optional(),
  isResolved: z.boolean().optional(),
  isOutdated: z.boolean().optional(),
  path: z.string().optional(),
  line: z.number().nullable().optional(),
  startLine: z.number().nullable().optional(),
  originalLine: z.number().nullable().optional(),
  originalStartLine: z.number().nullable().optional(),
  diffSide: z.string().nullable().optional(),
  startDiffSide: z.string().nullable().optional(),
  comments: z
    .object({
      totalCount: z.number().optional(),
      nodes: z.array(RawCommentSchema).optional(),
    })
    .optional(),
})
const RawRepositorySchema = z.object({
  allow_merge_commit: z.boolean().optional(),
  allow_rebase_merge: z.boolean().optional(),
  allow_squash_merge: z.boolean().optional(),
  delete_branch_on_merge: z.boolean().optional(),
  permissions: z
    .object({
      admin: z.boolean().optional(),
      push: z.boolean().optional(),
      maintain: z.boolean().optional(),
    })
    .optional(),
})
const ReviewThreadPageSchema = z.object({
  data: z
    .object({
      repository: z
        .object({
          pullRequest: z
            .object({
              reviewThreads: z
                .object({
                  nodes: z.array(RawReviewThreadSchema.nullable()).optional(),
                  pageInfo: z
                    .object({
                      hasNextPage: z.boolean().optional(),
                      endCursor: z.string().nullable().optional(),
                    })
                    .optional(),
                })
                .optional(),
            })
            .nullable()
            .optional(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
})
const RawFileSchema = z.object({
  sha: z.string().optional(),
  filename: z.string().optional(),
  previous_filename: z.string().optional(),
  status: z.string().optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  changes: z.number().optional(),
  patch: z.string().optional(),
  blob_url: z.string().optional(),
})
const AccountSchema = z.object({ login: z.string().optional() })
const MergeStateSchema = z.object({
  id: z.string().min(1),
  mergeStateStatus: z.string().nullable().optional(),
})
const StateSchema = z.object({ state: z.enum(['OPEN', 'CLOSED', 'MERGED']) })
const CheckRunSchema = z.object({
  bucket: z.string().optional(),
  link: z.string().optional(),
})

type ParsedRawActor = z.infer<typeof RawActorSchema>
type ParsedRawMetadataLabel = z.infer<typeof RawMetadataLabelSchema>
type ParsedRawMetadataMilestone = z.infer<typeof RawMetadataMilestoneSchema>
type ParsedRawSearchNode = z.infer<typeof RawSearchNodeSchema>
type ParsedRawSearchCliItem = z.infer<typeof RawSearchCliItemSchema>
type ParsedRawPullRequest = z.infer<typeof RawPullRequestSchema>
type ParsedRawCheck = z.infer<typeof RawCheckSchema>
type ParsedRawComment = z.infer<typeof RawCommentSchema>
type ParsedRawReview = z.infer<typeof RawReviewSchema>
type ParsedRawReviewThread = z.infer<typeof RawReviewThreadSchema>
type ParsedRawRepository = z.infer<typeof RawRepositorySchema>

const SEARCH_QUERY =
  'query($q:String!,$first:Int!,$cursor:String){search(query:$q,type:ISSUE,first:$first,after:$cursor){nodes{... on PullRequest{id number title url state isDraft updatedAt additions deletions comments{totalCount} author{login} repository{nameWithOwner} headRefName baseRefName reviewDecision}}pageInfo{hasNextPage endCursor}}}'

// Merge state makes search pages slow: the same page of 20 open pull requests
// took 9.6 to 11 s three times with it (once a 502) and 3 s without it, while
// nodes(ids:) returned their merge states in 1.4 s. The list's row state and
// merge filters read it, so each search page reads its merge states by ID.
const MERGE_STATE_QUERY =
  'query($ids:[ID!]!){nodes(ids:$ids){... on PullRequest{id mergeStateStatus}}}'

const ENABLE_AUTO_MERGE_MUTATION =
  'mutation($id:ID!,$method:PullRequestMergeMethod!,$head:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:$method,expectedHeadOid:$head}){clientMutationId}}'

/** The merge states in which GitHub merges now: nothing the base requires is missing. */
const MERGEABLE_NOW: ReadonlySet<string> = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE'])
const NOTHING_TO_WAIT_FOR =
  'It can be merged now: its base branch requires nothing more. Use Merge instead.'

const REVIEW_THREADS_QUERY =
  'query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){nodes{id isResolved isOutdated path line startLine originalLine originalStartLine diffSide startDiffSide comments(first:100){totalCount nodes{id databaseId body createdAt updatedAt url author{login}}}}pageInfo{hasNextPage endCursor}}}}}'

const PULL_REQUEST_FIELDS = [
  'additions',
  'assignees',
  'author',
  'autoMergeRequest',
  'baseRefName',
  'baseRefOid',
  'body',
  'changedFiles',
  'closedAt',
  'comments',
  'createdAt',
  'deletions',
  'headRefName',
  'headRefOid',
  'id',
  'isDraft',
  'labels',
  'maintainerCanModify',
  'mergeStateStatus',
  'mergeable',
  'mergedAt',
  'milestone',
  'number',
  'reviewDecision',
  'reviewRequests',
  'reviews',
  'state',
  'statusCheckRollup',
  'title',
  'updatedAt',
  'url',
].join(',')

const PULL_REQUEST_SEARCH_FIELDS = [
  'author',
  'commentsCount',
  'id',
  'isDraft',
  'number',
  'repository',
  'state',
  'title',
  'updatedAt',
  'url',
].join(',')

/**
 * GitHub-backed pull-request operations. The authenticated `gh` process owns
 * the token; neither its token nor GitHub response headers cross into the UI.
 */
export class PullRequestService {
  readonly images: PullRequestImageService
  readonly #run: GhRunner
  readonly #installed: () => Promise<boolean>
  readonly #now: () => number
  readonly #resolveProjects: (paths: readonly string[]) => Promise<Map<string, string>>

  #accountCache: Cache<PullRequestAccount> | undefined
  #listCache: { projectKey: string; value: PullRequestListResult } | undefined
  #detailCache = new Map<string, Cache<PullRequestDetail>>()
  #filesCache = new Map<string, Cache<PullRequestFilesResult>>()
  #metadataOptionsCache = new Map<string, Cache<PullRequestMetadataOptions>>()
  #repositoryCache = new Map<string, Cache<ParsedRawRepository>>()
  #reviewThreadsCache = new Map<string, Cache<ReviewThreadsResult>>()
  #projectCache: (Cache<Map<string, string>> & { projectKey: string }) | undefined
  #listInFlight: { projectKey: string; promise: Promise<PullRequestListResult> } | undefined
  /**
   * Actions taken on list rows, numbered. A list read that started before one
   * applies it to its rows when it lands, or it would put the row back as it was
   * (a merged pull request open again) in the cache and in the window.
   */
  #listActions: Array<{ seq: number; target: string; action: PullRequestAction }> = []
  #listActionSeq = 0
  #detailInFlight = new Map<string, Promise<PullRequestDetail>>()
  #filesInFlight = new Map<string, Promise<PullRequestFilesResult>>()
  #metadataOptionsInFlight = new Map<string, Promise<PullRequestMetadataOptions>>()
  #repositoryInFlight = new Map<string, Promise<ParsedRawRepository>>()
  #reviewThreadsInFlight = new Map<string, Promise<ReviewThreadsResult>>()

  constructor(
    options: {
      run?: GhRunner
      installed?: () => Promise<boolean>
      now?: () => number
      resolveProjects?: (paths: readonly string[]) => Promise<Map<string, string>>
    } = {},
  ) {
    this.#run = options.run ?? runGh
    this.#installed = options.installed ?? (() => isInstalled('gh'))
    this.#now = options.now ?? Date.now
    this.#resolveProjects = options.resolveProjects ?? resolveProjectRepositories
    this.images = new PullRequestImageService(this.#run, this.#now)
  }

  async list(projectPaths: readonly string[], refresh = false): Promise<PullRequestListResult> {
    const projectKey = sortedProjectKey(projectPaths)
    // Keep the last complete result available while the renderer refreshes it
    // in the background. Replacing 100+ useful rows with a multi-second
    // skeleton every 30 seconds makes navigation feel like a cold start.
    if (!refresh && this.#listCache?.projectKey === projectKey) {
      return this.#listCache.value
    }
    if (this.#listInFlight?.projectKey === projectKey) {
      return this.#listInFlight.promise
    }

    const pending = this.#loadList(projectPaths, projectKey, refresh).finally(() => {
      if (this.#listInFlight?.promise === pending) this.#listInFlight = undefined
    })
    this.#listInFlight = { projectKey, promise: pending }
    return pending
  }

  async detail(
    repository: string,
    number: number,
    projectPaths: readonly string[],
    refresh = false,
  ): Promise<PullRequestDetail> {
    const key = targetKey(repository, number)
    const cached = refresh ? undefined : readCache(this.#detailCache, key, this.#now())
    if (cached) return cached
    const existing = this.#detailInFlight.get(key)
    if (existing) return existing

    const pending = this.#loadDetail(repository, number, projectPaths, refresh)
      .then((value) => {
        if (this.#detailInFlight.get(key) !== pending) {
          throw new Error('Pull request changed while loading. Refresh and try again.')
        }
        this.#invalidateFiles(key, value)
        // A detail missing its conversations retries them on the next open.
        if (value.reviewThreadsUnavailable) return value
        const now = this.#now()
        writeCache(
          this.#detailCache,
          key,
          {
            value,
            expiresAt:
              now +
              (value.state === 'OPEN' && value.mergeable === 'UNKNOWN'
                ? DETAIL_UNSETTLED_TTL_MS
                : DETAIL_TTL_MS),
          },
          DETAIL_CACHE_LIMIT,
          now,
        )
        return value
      })
      .finally(() => {
        if (this.#detailInFlight.get(key) === pending) this.#detailInFlight.delete(key)
      })
    this.#detailInFlight.set(key, pending)
    return pending
  }

  async files(
    repository: string,
    number: number,
    comparison: Pick<PullRequestFilesResult, 'headRefOid' | 'baseRefOid'>,
    page = 1,
    refresh = false,
  ): Promise<PullRequestFilesResult> {
    const key = `${targetKey(repository, number)}:${comparison.headRefOid}:${comparison.baseRefOid}:${page}`
    const cached = refresh ? undefined : readCache(this.#filesCache, key, this.#now())
    if (cached) return cached
    if (refresh) this.#invalidateFiles(targetKey(repository, number))
    const existing = this.#filesInFlight.get(key)
    if (existing) return existing

    const pending = this.#loadFiles(repository, number, comparison, page)
      .then((value) => {
        if (this.#filesInFlight.get(key) !== pending) {
          throw new Error('Pull request comparison changed while loading. Refresh and try again.')
        }
        const now = this.#now()
        writeCache(
          this.#filesCache,
          key,
          { value, expiresAt: now + FILES_TTL_MS },
          FILES_CACHE_LIMIT,
          now,
        )
        return value
      })
      .finally(() => {
        if (this.#filesInFlight.get(key) === pending) this.#filesInFlight.delete(key)
      })
    this.#filesInFlight.set(key, pending)
    return pending
  }

  /** The signed-in GitHub account, from the same short cache the list uses. */
  account(refresh = false): Promise<PullRequestAccount> {
    return this.#account(refresh)
  }

  async metadataOptions(repository: string, refresh = false): Promise<PullRequestMetadataOptions> {
    const key = repository.toLowerCase()
    const cached = refresh ? undefined : readCache(this.#metadataOptionsCache, key, this.#now())
    if (cached) return cached
    const existing = this.#metadataOptionsInFlight.get(key)
    if (existing) return existing

    const pending = this.#loadMetadataOptions(repository).finally(() => {
      if (this.#metadataOptionsInFlight.get(key) === pending) {
        this.#metadataOptionsInFlight.delete(key)
      }
    })
    this.#metadataOptionsInFlight.set(key, pending)
    return pending
  }

  async action(
    repository: string,
    number: number,
    action: PullRequestAction,
  ): Promise<PullRequestActionResult> {
    try {
      return await this.#act(repository, number, action)
    } catch (cause) {
      // Refused, it is not as it was read (new commits, say): asked about that again, it would
      // be refused again.
      this.#forgetDetail(targetKey(repository, number))
      throw refusal(cause)
    }
  }

  async #act(
    repository: string,
    number: number,
    action: PullRequestAction,
  ): Promise<PullRequestActionResult> {
    const url = pullRequestUrl(repository, number)
    let message: string
    /** The pull request is as the action asked now, so a cached list may show it. */
    let applied = true

    switch (action.type) {
      case 'comment':
        await runApiMutation(this.#run, 'POST', `repos/${repository}/issues/${number}/comments`, {
          body: action.body,
        })
        message = 'Comment added'
        break

      case 'review': {
        const event =
          action.verdict === 'approve'
            ? 'APPROVE'
            : action.verdict === 'request_changes'
              ? 'REQUEST_CHANGES'
              : 'COMMENT'
        await runApiMutation(this.#run, 'POST', `repos/${repository}/pulls/${number}/reviews`, {
          event,
          body: action.body,
          commit_id: action.commitId,
        })
        message =
          action.verdict === 'approve'
            ? 'Review approved'
            : action.verdict === 'request_changes'
              ? 'Changes requested'
              : 'Review submitted'
        break
      }

      case 'inline_comment':
        await runApiMutation(this.#run, 'POST', `repos/${repository}/pulls/${number}/comments`, {
          body: action.body,
          commit_id: action.commitId,
          path: action.path,
          line: action.line,
          side: action.side,
        })
        message = 'Inline comment added'
        break

      case 'reply_to_review':
        await runApiMutation(
          this.#run,
          'POST',
          `repos/${repository}/pulls/${number}/comments/${action.commentId}/replies`,
          { body: action.body },
        )
        message = 'Reply added'
        break

      case 'update_comment': {
        const endpoint =
          action.kind === 'issue'
            ? `repos/${repository}/issues/comments/${action.commentId}`
            : `repos/${repository}/pulls/comments/${action.commentId}`
        await runApiMutation(this.#run, 'PATCH', endpoint, { body: action.body })
        message = 'Comment updated'
        break
      }

      case 'delete_comment': {
        const endpoint =
          action.kind === 'issue'
            ? `repos/${repository}/issues/comments/${action.commentId}`
            : `repos/${repository}/pulls/comments/${action.commentId}`
        await runApiMutation(this.#run, 'DELETE', endpoint)
        message = 'Comment deleted'
        break
      }

      case 'resolve_thread': {
        const mutation = action.resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
        const query = `mutation($threadId:ID!){${mutation}(input:{threadId:$threadId}){thread{id}}}`
        await this.#run([
          'api',
          'graphql',
          '-f',
          `query=${query}`,
          '-f',
          `threadId=${action.threadId}`,
        ])
        message = action.resolved ? 'Conversation resolved' : 'Conversation reopened'
        break
      }

      case 'edit': {
        const input = {
          ...(action.title === undefined ? {} : { title: action.title }),
          ...(action.body === undefined ? {} : { body: action.body }),
        }
        if (Object.keys(input).length === 0) {
          throw new Error('Choose a title or description to update')
        }
        await runApiMutation(this.#run, 'PATCH', `repos/${repository}/pulls/${number}`, input)
        message = 'Pull request updated'
        break
      }

      case 'update_metadata': {
        const direct = directMetadataMutation(repository, number, action)
        if (direct) {
          await runApiMutation(this.#run, direct.method, direct.endpoint, direct.input)
        } else {
          const args = ['pr', 'edit', url]
          if (action.baseRefName !== undefined) args.push('--base', action.baseRefName)
          appendFlags(args, '--add-reviewer', action.addReviewers)
          appendFlags(args, '--remove-reviewer', action.removeReviewers)
          appendFlags(args, '--add-assignee', action.addAssignees)
          appendFlags(args, '--remove-assignee', action.removeAssignees)
          appendFlags(args, '--add-label', action.addLabels)
          appendFlags(args, '--remove-label', action.removeLabels)
          if (action.milestone === null) args.push('--remove-milestone')
          else if (action.milestone !== undefined) args.push('--milestone', action.milestone)
          if (args.length === 3) throw new Error('No pull-request metadata changed')
          await this.#run(args)
        }
        message = 'Pull request metadata updated'
        break
      }

      case 'set_draft':
        await this.#run(['pr', 'ready', url, ...(action.draft ? ['--undo'] : [])])
        message = action.draft ? 'Converted to draft' : 'Marked ready for review'
        break

      case 'close':
        await runApiMutation(this.#run, 'PATCH', `repos/${repository}/pulls/${number}`, {
          state: 'closed',
        })
        message = 'Pull request closed'
        break

      case 'reopen':
        await runApiMutation(this.#run, 'PATCH', `repos/${repository}/pulls/${number}`, {
          state: 'open',
        })
        message = 'Pull request reopened'
        break

      case 'update_branch': {
        const said = await this.#run([
          'pr',
          'update-branch',
          url,
          ...(action.rebase ? ['--rebase'] : []),
        ]).catch((cause: unknown) => {
          throw cause instanceof Error && /due to conflicts/i.test(cause.message)
            ? new Error('Resolve its conflicts with the base branch first.')
            : cause
        })
        // gh also succeeds when there is nothing to bring in.
        message = /already up-to-date/i.test(said)
          ? 'Its branch is up to date already'
          : action.rebase
            ? 'Branch rebased'
            : 'Base branch merged into pull request'
        break
      }

      case 'rerun_checks': {
        const rerun = await this.#rerunChecks(repository, url, action.failedOnly)
        if (rerun) {
          // Other runs may have restarted: the cached checks are stale either way.
          this.#invalidate(repository, number, action)
          throw rerun.failure
        }
        message = action.failedOnly ? 'Failed checks restarted' : 'Checks restarted'
        break
      }

      case 'merge':
        await this.#run([
          'pr',
          'merge',
          url,
          `--${action.method}`,
          '--match-head-commit',
          action.expectedHeadOid,
          ...(action.deleteBranch ? ['--delete-branch'] : []),
        ]).catch((cause: unknown) => {
          throw mergeFailure(cause)
        })
        // gh also succeeds when the base has a merge queue, which may still refuse it.
        switch (await this.#stateNow(url)) {
          case 'MERGED':
            message = 'Pull request merged'
            break
          case undefined:
            applied = false
            message = 'Sent to GitHub to merge'
            break
          default:
            applied = false
            message = 'Added to the merge queue'
        }
        break

      case 'enable_auto_merge':
        await this.#enableAutoMerge(url, action).catch((cause: unknown) => {
          throw mergeFailure(cause)
        })
        message = 'Auto-merge enabled'
        break

      case 'disable_auto_merge':
        await this.#run(['pr', 'merge', url, '--disable-auto'])
        message = 'Auto-merge disabled'
        break
    }

    this.#invalidate(repository, number, action, applied)
    return { message }
  }

  /** Its state as GitHub has it now, or undefined when that could not be read. */
  async #stateNow(url: string): Promise<PullRequestListItem['state'] | undefined> {
    try {
      const output = await this.#run(['pr', 'view', url, '--json', 'state'])
      return parseJson(output, 'pull-request state', StateSchema).state
    } catch {
      return undefined
    }
  }

  /**
   * `gh pr merge --auto` drops `--auto` and merges at once when nothing the base requires is
   * missing, also while other checks run or have failed. So this asks GitHub for the auto-merge
   * itself, which never merges, and says so when there is nothing to wait for.
   */
  async #enableAutoMerge(
    url: string,
    action: Extract<PullRequestAction, { type: 'enable_auto_merge' }>,
  ): Promise<void> {
    const { id, mergeStateStatus } = parseJson(
      await this.#run(['pr', 'view', url, '--json', 'id,mergeStateStatus']),
      'pull-request merge state',
      MergeStateSchema,
    )
    if (MERGEABLE_NOW.has(mergeStateStatus ?? '')) throw new Error(NOTHING_TO_WAIT_FOR)
    await this.#run([
      'api',
      'graphql',
      '-f',
      `query=${ENABLE_AUTO_MERGE_MUTATION}`,
      '-f',
      `id=${id}`,
      '-f',
      `method=${action.method.toUpperCase()}`,
      '-f',
      `head=${action.expectedHeadOid}`,
    ])
  }

  async #loadMetadataOptions(repository: string): Promise<PullRequestMetadataOptions> {
    const endpoint = (path: string) => `repos/${repository}/${path}`
    const [reviewerSource, assigneeSource, labelSource, milestoneSource, branchSource] =
      await Promise.all([
        optionalMetadataSource(
          this.#loadMetadataPages(endpoint('collaborators?per_page=100'), RawActorSchema),
        ),
        optionalMetadataSource(
          this.#loadMetadataPages(endpoint('assignees?per_page=100'), RawActorSchema),
        ),
        optionalMetadataSource(
          this.#loadMetadataPages(endpoint('labels?per_page=100'), RawMetadataLabelSchema),
        ),
        optionalMetadataSource(
          this.#loadMetadataPages(
            endpoint('milestones?state=open&per_page=100'),
            RawMetadataMilestoneSchema,
          ),
        ),
        optionalMetadataSource(
          this.#loadMetadataPages(endpoint('branches?per_page=100'), RawMetadataBranchSchema),
        ),
      ])
    const unavailable: PullRequestMetadataOptions['unavailable'] = []
    if (reviewerSource.unavailable) unavailable.push('reviewers')
    if (assigneeSource.unavailable) unavailable.push('assignees')
    if (labelSource.unavailable) unavailable.push('labels')
    if (milestoneSource.unavailable) unavailable.push('milestones')
    if (branchSource.unavailable) unavailable.push('baseBranches')

    const value: PullRequestMetadataOptions = {
      reviewers: uniqueActors(reviewerSource.items),
      assignees: uniqueActors(assigneeSource.items),
      labels: uniqueMetadataLabels(labelSource.items),
      milestones: uniqueMetadataMilestones(milestoneSource.items),
      baseBranches: uniqueStrings(branchSource.items.flatMap((branch) => branch.name ?? [])).sort(
        comparePullRequestText,
      ),
      unavailable,
      truncated: [reviewerSource, assigneeSource, labelSource, milestoneSource, branchSource].some(
        (source) => source.truncated,
      ),
    }
    // A list GitHub kept back once is asked for again, not missing for the next five minutes.
    if (unavailable.length > 0) return value
    const now = this.#now()
    writeCache(
      this.#metadataOptionsCache,
      repository.toLowerCase(),
      { value, expiresAt: now + METADATA_OPTIONS_TTL_MS },
      METADATA_OPTIONS_CACHE_LIMIT,
      now,
    )
    return value
  }

  /**
   * One page at a time, up to the limit. `gh api --paginate` read every page
   * before the limit applied, and a repository with thousands of branches ran
   * into gh's timeout, leaving the picker empty.
   */
  async #loadMetadataPages<T>(
    endpoint: string,
    itemSchema: z.ZodType<T>,
  ): Promise<{ items: T[]; truncated: boolean }> {
    const items: T[] = []
    for (let page = 1; ; page += 1) {
      const output = await this.#run(['api', `${endpoint}&page=${page}`], {
        maxBytes: 16 * 1024 * 1024,
      })
      const entries = parseJson(output, `metadata options from ${endpoint}`, z.array(itemSchema))
      if (items.length >= METADATA_OPTIONS_LIMIT) return { items, truncated: entries.length > 0 }
      items.push(...entries)
      if (entries.length < METADATA_PAGE_SIZE) break
    }
    return {
      items: items.slice(0, METADATA_OPTIONS_LIMIT),
      truncated: items.length > METADATA_OPTIONS_LIMIT,
    }
  }

  async #loadList(
    projectPaths: readonly string[],
    projectKey: string,
    refresh: boolean,
  ): Promise<PullRequestListResult> {
    const startedAfter = this.#listActionSeq
    const account = await this.#account(refresh)
    if (!account.authenticated) {
      const value = { account, items: [], fetchedAt: this.#now(), truncated: false }
      this.#listCache = { projectKey, value }
      return value
    }

    const [history, active, projects] = await Promise.all([
      Promise.allSettled([
        this.#searchHistory('authored'),
        this.#searchHistory('review-requested'),
        this.#searchHistory('reviewed'),
      ]),
      Promise.allSettled([
        this.#searchActive('authored'),
        this.#searchActive('review-requested'),
        this.#searchActive('reviewed'),
      ]),
      this.#projects(projectPaths, refresh),
    ])
    // Each search fails on its own: authored pull requests still list when the
    // review-requested search fails, and the other way round. An open pull
    // request whose open search failed still lists from its history search,
    // without merge state. Only when every search failed does the list fail.
    const searches = [...history, ...active]
    const failure = searches.find((search) => search.status === 'rejected')
    if (failure && searches.every((search) => search.status === 'rejected')) throw failure.reason
    const combined = new Map<string, PullRequestListItem>()
    for (const item of searches.flatMap((search) =>
      search.status === 'fulfilled' ? search.value.items : [],
    )) {
      const existing = combined.get(item.id)
      const relationship =
        existing && existing.relationship !== item.relationship
          ? 'both'
          : (existing?.relationship ?? item.relationship)
      const localProjectPath = projects.get(item.repository.toLowerCase())
      combined.set(item.id, {
        ...(existing ?? item),
        ...item,
        relationship,
        ...(localProjectPath ? { localProjectPath } : {}),
      })
    }
    const later = this.#listActions.filter(({ seq }) => seq > startedAfter)
    const items = [...combined.values()]
      .map((item) =>
        later.reduce(
          (row, { target, action }) =>
            targetKey(row.repository, row.number) === target
              ? applyActionToListItem(row, action)
              : row,
          item,
        ),
      )
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    const value = {
      account,
      items,
      fetchedAt: this.#now(),
      truncated: history.some((search) => search.status === 'fulfilled' && search.value.truncated),
      // A failed search leaves the list incomplete too, for a reason of its own.
      ...(failure
        ? {
            searchFailed: searchTimedOut(failure.reason)
              ? ('timeout' as const)
              : ('error' as const),
          }
        : {}),
    }
    this.#listCache = { projectKey, value }
    return value
  }

  async #loadDetail(
    repository: string,
    number: number,
    projectPaths: readonly string[],
    refresh: boolean,
  ): Promise<PullRequestDetail> {
    const url = pullRequestUrl(repository, number)
    const [account, pullRequestOutput, repositoryOutput, threadResult, projects] =
      await Promise.all([
        this.#account(refresh),
        this.#run(['pr', 'view', url, '--json', PULL_REQUEST_FIELDS]),
        this.#repository(repository, refresh),
        this.#cachedReviewThreads(repository, number, refresh),
        this.#projects(projectPaths, refresh),
      ])
    const raw = parseJson(pullRequestOutput, 'pull-request detail', RawPullRequestSchema)
    const repo = repositoryOutput
    const viewerLogin = account.login ?? ''
    const relationship: PullRequestListItem['relationship'] =
      actor(raw.author).login.toLowerCase() === viewerLogin.toLowerCase() ? 'authored' : 'reviewing'
    const allComments = raw.comments ?? []
    const comments = allComments
      .slice(-100)
      .map((comment) => normalizeComment(comment, viewerLogin))
    // A pending review is the viewer's unsubmitted draft and has no submission time.
    const allReviews = (raw.reviews ?? []).flatMap((review) =>
      review.submittedAt ? [normalizeReview(review, viewerLogin)] : [],
    )
    const reviews = allReviews.slice(-100)
    const owner = repository.split('/')[0] ?? ''
    const requestedReviewers = (raw.reviewRequests ?? []).map((request) =>
      reviewRequestActor(request, owner),
    )
    // Reviewer state must see reviews older than the displayed tail too.
    const reviewers = mergeReviewers(requestedReviewers, allReviews)
    const localProjectPath = projects.get(repository.toLowerCase())
    const listItem = normalizeListItem(
      {
        id: raw.id,
        number: raw.number,
        title: raw.title,
        url: raw.url,
        state: raw.state,
        isDraft: raw.isDraft,
        updatedAt: raw.updatedAt,
        additions: raw.additions,
        deletions: raw.deletions,
        comments: { totalCount: allComments.length },
        repository: { nameWithOwner: repository },
        ...(!(raw.author === undefined) ? { author: raw.author } : {}),
        ...(!(raw.headRefName === undefined)
          ? {
              headRefName: raw.headRefName,
            }
          : {}),
        ...(!(raw.baseRefName === undefined)
          ? {
              baseRefName: raw.baseRefName,
            }
          : {}),
        ...(!(raw.reviewDecision === undefined)
          ? {
              reviewDecision: raw.reviewDecision,
            }
          : {}),
        ...(!(raw.mergeStateStatus === undefined)
          ? {
              mergeStateStatus: raw.mergeStateStatus,
            }
          : {}),
      },
      relationship,
    )

    const detail: PullRequestDetail = {
      ...listItem,
      ...(localProjectPath ? { localProjectPath } : {}),
      body: raw.body ?? '',
      createdAt: requiredString(raw.createdAt, 'createdAt'),
      ...(raw.closedAt ? { closedAt: raw.closedAt } : {}),
      ...(raw.mergedAt ? { mergedAt: raw.mergedAt } : {}),
      headRefOid: requiredString(raw.headRefOid, 'headRefOid'),
      baseRefOid: requiredString(raw.baseRefOid, 'baseRefOid'),
      changedFiles: raw.changedFiles ?? 0,
      mergeable: normalizeMergeable(raw.mergeable),
      maintainerCanModify: raw.maintainerCanModify === true,
      ...normalizeAutoMerge(raw.autoMergeRequest),
      reviewers,
      requestedReviewers,
      assignees: (raw.assignees ?? []).map(actor),
      labels: (raw.labels ?? []).flatMap((label) =>
        label.name && /^[0-9a-fA-F]{6}$/.test(label.color ?? '')
          ? [{ name: label.name, color: label.color! }]
          : [],
      ),
      ...(raw.milestone?.title ? { milestone: raw.milestone?.title } : {}),
      checks: (raw.statusCheckRollup ?? []).map(normalizeCheck),
      comments,
      reviews,
      reviewThreads: threadResult.threads.map((thread) =>
        normalizeReviewThread(thread, viewerLogin),
      ),
      reviewThreadsTruncated: threadResult.truncated,
      ...(threadResult.unavailable ? { reviewThreadsUnavailable: true } : {}),
      permissions: {
        canPush:
          repo.permissions?.push === true ||
          repo.permissions?.maintain === true ||
          repo.permissions?.admin === true,
        canAdmin: repo.permissions?.admin === true,
      },
      mergeMethods: {
        merge: repo.allow_merge_commit ?? true,
        rebase: repo.allow_rebase_merge ?? true,
        squash: repo.allow_squash_merge ?? true,
        deleteBranchOnMerge: repo.delete_branch_on_merge === true,
      },
    }
    return detail
  }

  async #loadFiles(
    repository: string,
    number: number,
    comparison: Pick<PullRequestFilesResult, 'headRefOid' | 'baseRefOid'>,
    page: number,
  ): Promise<PullRequestFilesResult> {
    const verifyComparison = async () => {
      const output = await this.#run([
        'pr',
        'view',
        pullRequestUrl(repository, number),
        '--json',
        'headRefOid,baseRefOid',
      ])
      const actual = parseJson(
        output,
        'pull-request comparison',
        z.object({
          headRefOid: z.string().min(1),
          baseRefOid: z.string().min(1),
        }),
      )
      if (
        actual.headRefOid !== comparison.headRefOid ||
        actual.baseRefOid !== comparison.baseRefOid
      ) {
        this.#invalidateFiles(targetKey(repository, number))
        throw new Error(
          'Pull request comparison changed. Refresh the pull request before reviewing files.',
        )
      }
    }
    await verifyComparison()
    const output = await this.#run([
      'api',
      `repos/${repository}/pulls/${number}/files?per_page=${FILES_PAGE_SIZE}&page=${page}`,
    ])
    const raw = parseJson(output, 'pull-request files', z.array(RawFileSchema))
    await verifyComparison()
    const files = raw.map(normalizeFile)
    return { ...comparison, files, page, hasMore: files.length === FILES_PAGE_SIZE }
  }

  async #searchHistory(search: PullRequestSearch): Promise<{
    items: PullRequestListItem[]
    truncated: boolean
  }> {
    const flag =
      search === 'authored'
        ? '--author'
        : search === 'review-requested'
          ? '--review-requested'
          : '--reviewed-by'
    const relationship: PullRequestListItem['relationship'] =
      search === 'authored' ? 'authored' : 'reviewing'
    const output = await this.#run([
      'search',
      'prs',
      flag,
      '@me',
      '--limit',
      String(SEARCH_LIMIT),
      '--sort',
      'updated',
      '--order',
      'desc',
      '--json',
      PULL_REQUEST_SEARCH_FIELDS,
    ])
    const raw = parseJson(output, 'pull-request search', z.array(RawSearchCliItemSchema))
    return {
      items: raw.map((item) => normalizeSearchItem(item, relationship)),
      truncated: raw.length >= SEARCH_LIMIT,
    }
  }

  async #searchActive(search: PullRequestSearch): Promise<{
    items: PullRequestListItem[]
    truncated: boolean
  }> {
    const qualifier =
      search === 'authored'
        ? 'author:@me'
        : search === 'review-requested'
          ? 'review-requested:@me'
          : 'reviewed-by:@me'
    const query = `is:pr is:open ${qualifier} sort:updated-desc`
    const relationship: PullRequestListItem['relationship'] =
      search === 'authored' ? 'authored' : 'reviewing'
    const items: PullRequestListItem[] = []
    let cursor: string | undefined
    let hasNextPage = true
    let pageSize = SEARCH_PAGE_SIZE
    const readPage = () => {
      const args = ['api', 'graphql', '-f', `query=${SEARCH_QUERY}`, '-f', `q=${query}`]
      // -F sends the page size as a number; GraphQL rejects a string for Int!.
      args.push('-F', `first=${pageSize}`)
      if (cursor) args.push('-f', `cursor=${cursor}`)
      return this.#run(args)
    }

    const mergeStates: Array<Promise<Map<string, string>>> = []

    while (hasNextPage && items.length < SEARCH_LIMIT) {
      let output: string
      try {
        output = await readPage()
      } catch (error) {
        // A smaller page asks GitHub for fewer pull requests at once. The pages
        // after it stay small; a second timeout fails this search.
        if (pageSize === SEARCH_RETRY_PAGE_SIZE || !isGatewayTimeout(error)) throw error
        pageSize = SEARCH_RETRY_PAGE_SIZE
        output = await readPage()
      }
      const page = parseJson(output, 'pull-request search', RawSearchPageSchema)
      const search = page.data?.search
      const pageItems = (search?.nodes ?? []).flatMap((node) =>
        node ? [normalizeListItem(node, relationship)] : [],
      )
      items.push(...pageItems)
      // Loads while the next search page does.
      if (pageItems.length > 0) mergeStates.push(this.#mergeStates(pageItems.map(({ id }) => id)))
      hasNextPage = search?.pageInfo?.hasNextPage === true
      cursor = search?.pageInfo?.endCursor ?? undefined
      if (hasNextPage && !cursor) break
    }

    const states = new Map((await Promise.all(mergeStates)).flatMap((page) => [...page]))
    return {
      items: items.slice(0, SEARCH_LIMIT).map((item) => {
        const mergeStateStatus = states.get(item.id)
        return mergeStateStatus ? { ...item, mergeStateStatus } : item
      }),
      truncated: hasNextPage,
    }
  }

  /**
   * Merge states by pull-request node ID. It never rejects: a later search page
   * that fails leaves these reads unawaited, and a missing merge state only
   * leaves a row without its merge status.
   */
  async #mergeStates(ids: readonly string[]): Promise<Map<string, string>> {
    const args = ['api', 'graphql', '-f', `query=${MERGE_STATE_QUERY}`]
    for (const id of ids) args.push('-f', `ids[]=${id}`)
    try {
      const output = await this.#run(args)
      const page = parseJson(output, 'pull-request merge states', RawMergeStatesSchema)
      return new Map(
        (page.data?.nodes ?? []).flatMap((node) =>
          node?.id && node.mergeStateStatus ? [[node.id, node.mergeStateStatus] as const] : [],
        ),
      )
    } catch {
      // The rows still list, without merge state, until the next refresh.
      return new Map()
    }
  }

  async #reviewThreads(repository: string, number: number): Promise<ReviewThreadsResult> {
    const [owner, name] = repository.split('/')
    if (!owner || !name) throw new Error('GitHub repository must have an owner and name')
    const threads: ParsedRawReviewThread[] = []
    let cursor: string | undefined
    let hasNextPage = true

    while (hasNextPage && threads.length < REVIEW_THREAD_LIMIT) {
      const args = [
        'api',
        'graphql',
        '-f',
        `query=${REVIEW_THREADS_QUERY}`,
        '-f',
        `owner=${owner}`,
        '-f',
        `name=${name}`,
        '-F',
        `number=${number}`,
      ]
      if (cursor) args.push('-f', `cursor=${cursor}`)
      const page = parseJson(await this.#run(args), 'review threads', ReviewThreadPageSchema)
      const connection = page.data?.repository?.pullRequest?.reviewThreads
      for (const thread of connection?.nodes ?? []) {
        if (thread) threads.push(thread)
      }
      hasNextPage = connection?.pageInfo?.hasNextPage === true
      cursor = connection?.pageInfo?.endCursor ?? undefined
      if (hasNextPage && !cursor) break
    }

    return { threads: threads.slice(0, REVIEW_THREAD_LIMIT), truncated: hasNextPage }
  }

  async #account(refresh: boolean): Promise<PullRequestAccount> {
    if (!refresh && this.#accountCache && this.#accountCache.expiresAt > this.#now()) {
      return this.#accountCache.value
    }

    let value: PullRequestAccount
    if (!(await this.#installed())) {
      value = {
        available: false,
        authenticated: false,
        error: 'GitHub CLI is not installed',
      }
    } else {
      try {
        const raw = parseJson(await this.#run(['api', 'user']), 'GitHub account', AccountSchema)
        value = raw.login
          ? { available: true, authenticated: true, login: raw.login }
          : {
              available: true,
              authenticated: false,
              error: 'GitHub CLI did not return an account',
            }
      } catch (error) {
        if (!signedOut(error)) {
          // Offline, a slow GitHub or a rate limit says nothing about the sign-in. Keep
          // the account last read, or fail this read, rather than cache a sign-out that
          // empties the list and makes the user's own pull requests read as others'.
          const known = this.#accountCache?.value
          if (known?.authenticated) return known
          throw error
        }
        value = {
          available: true,
          authenticated: false,
          error: 'Sign in with `gh auth login` to load pull requests',
        }
      }
    }

    this.#accountCache = { value, expiresAt: this.#now() + ACCOUNT_TTL_MS }
    return value
  }

  async #projects(paths: readonly string[], refresh: boolean): Promise<Map<string, string>> {
    const projectKey = sortedProjectKey(paths)
    if (
      !refresh &&
      this.#projectCache?.projectKey === projectKey &&
      this.#projectCache.expiresAt > this.#now()
    ) {
      return this.#projectCache.value
    }
    const value = await this.#resolveProjects(paths)
    this.#projectCache = { projectKey, value, expiresAt: this.#now() + PROJECTS_TTL_MS }
    return value
  }

  async #repository(repository: string, refresh: boolean): Promise<ParsedRawRepository> {
    const key = repository.toLowerCase()
    const cached = refresh ? undefined : readCache(this.#repositoryCache, key, this.#now())
    if (cached) return cached
    const existing = this.#repositoryInFlight.get(key)
    if (existing) return existing

    // A failed read must not stand in for real permissions and merge methods.
    const pending = this.#run(['api', `repos/${repository}`])
      .then((output) => parseJson(output, 'repository detail', RawRepositorySchema))
      .then((value) => {
        const now = this.#now()
        writeCache(
          this.#repositoryCache,
          key,
          { value, expiresAt: now + REPOSITORY_TTL_MS },
          REPOSITORY_CACHE_LIMIT,
          now,
        )
        return value
      })
      .finally(() => {
        if (this.#repositoryInFlight.get(key) === pending) this.#repositoryInFlight.delete(key)
      })
    this.#repositoryInFlight.set(key, pending)
    return pending
  }

  async #cachedReviewThreads(
    repository: string,
    number: number,
    refresh: boolean,
  ): Promise<ReviewThreadsResult> {
    const key = targetKey(repository, number)
    const cached = refresh ? undefined : readCache(this.#reviewThreadsCache, key, this.#now())
    if (cached) return cached
    const existing = this.#reviewThreadsInFlight.get(key)
    if (existing) return existing

    const pending = this.#reviewThreads(repository, number)
      .catch((): ReviewThreadsResult => ({ threads: [], truncated: false, unavailable: true }))
      .then((value) => {
        if (this.#reviewThreadsInFlight.get(key) !== pending) {
          throw new Error('Review conversations changed while loading. Refresh and try again.')
        }
        // The rest of the detail stays useful; the next read retries the conversations.
        if (value.unavailable) return value
        const now = this.#now()
        writeCache(
          this.#reviewThreadsCache,
          key,
          { value, expiresAt: now + REVIEW_THREADS_TTL_MS },
          REVIEW_THREADS_CACHE_LIMIT,
          now,
        )
        return value
      })
      .finally(() => {
        if (this.#reviewThreadsInFlight.get(key) === pending) {
          this.#reviewThreadsInFlight.delete(key)
        }
      })
    this.#reviewThreadsInFlight.set(key, pending)
    return pending
  }

  /** Restarts what it can; the error of a run that would not restart comes back, not thrown. */
  async #rerunChecks(
    repository: string,
    url: string,
    failedOnly: boolean,
  ): Promise<{ failure: unknown } | undefined> {
    const output = await this.#run([
      'pr',
      'checks',
      url,
      '--json',
      'bucket,link,name,state,workflow',
    ])
    const checks = parseJson(output, 'pull-request checks', z.array(CheckRunSchema))
    const runIds = new Set<string>()
    // GitHub restarts a run only once all of its jobs have ended, and one
    // that still runs is running already.
    const running = new Set<string>()
    for (const check of checks) {
      const runId = /\/actions\/runs\/(\d+)/.exec(check.link ?? '')?.[1]
      if (!runId) continue
      if (check.bucket === 'pending') running.add(runId)
      if (failedOnly && check.bucket !== 'fail' && check.bucket !== 'cancel') continue
      runIds.add(runId)
    }
    for (const runId of running) runIds.delete(runId)
    if (runIds.size === 0) throw new Error('No GitHub Actions runs are available to restart')
    const results = await Promise.allSettled(
      [...runIds].map((runId) =>
        this.#run([
          'run',
          'rerun',
          runId,
          '--repo',
          repository,
          ...(failedOnly ? ['--failed'] : []),
        ]),
      ),
    )
    const failed = results.find((result) => result.status === 'rejected')
    return failed ? { failure: failed.reason } : undefined
  }

  #invalidate(repository: string, number: number, action: PullRequestAction, applied = true): void {
    const target = targetKey(repository, number)
    if (applied) this.#listActions.push({ seq: ++this.#listActionSeq, target, action })
    // Only reads still in flight need them; a few dozen covers any burst of actions.
    if (this.#listActions.length > 64) this.#listActions.splice(0, this.#listActions.length - 64)
    const cachedList = this.#listCache
    if (cachedList && applied) {
      const items = cachedList.value.items.map((item) =>
        targetKey(item.repository, item.number) === target
          ? applyActionToListItem(item, action)
          : item,
      )
      this.#listCache = {
        ...cachedList,
        value: { ...cachedList.value, items },
      }
    }

    this.#forgetDetail(target)

    const comparisonChanged =
      action.type === 'update_branch' ||
      (action.type === 'update_metadata' && action.baseRefName !== undefined)
    if (comparisonChanged) this.#invalidateFiles(target)

    if (comparisonChanged || actionChangesReviewThreads(action)) {
      this.#reviewThreadsCache.delete(target)
      this.#reviewThreadsInFlight.delete(target)
    }
  }

  /** The next read asks GitHub, and one already running is not taken for it. */
  #forgetDetail(target: string): void {
    this.#detailCache.delete(target)
    this.#detailInFlight.delete(target)
  }

  // Files keys carry both OIDs, so pages of the comparison still in force stay valid.
  #invalidateFiles(
    target: string,
    current?: Pick<PullRequestFilesResult, 'headRefOid' | 'baseRefOid'>,
  ): void {
    const kept = current && `${target}:${current.headRefOid}:${current.baseRefOid}:`
    for (const cache of [this.#filesCache, this.#filesInFlight]) {
      for (const key of cache.keys()) {
        if (key.startsWith(`${target}:`) && !(kept && key.startsWith(kept))) cache.delete(key)
      }
    }
  }
}

function applyActionToListItem(
  item: PullRequestListItem,
  action: PullRequestAction,
): PullRequestListItem {
  switch (action.type) {
    case 'comment':
      return { ...item, commentsCount: item.commentsCount + 1 }
    case 'edit':
      return {
        ...item,
        ...(action.title === undefined ? {} : { title: action.title }),
      }
    case 'update_metadata':
      return {
        ...item,
        ...(action.baseRefName === undefined ? {} : { baseRefName: action.baseRefName }),
      }
    case 'set_draft':
      return { ...item, state: 'OPEN', isDraft: action.draft }
    case 'close':
      return { ...item, state: 'CLOSED' }
    case 'reopen':
      return { ...item, state: 'OPEN' }
    case 'merge':
      return { ...item, state: 'MERGED', isDraft: false }
    default:
      return item
  }
}

function actionChangesReviewThreads(action: PullRequestAction): boolean {
  return (
    action.type === 'inline_comment' ||
    action.type === 'reply_to_review' ||
    action.type === 'resolve_thread' ||
    ((action.type === 'update_comment' || action.type === 'delete_comment') &&
      action.kind === 'review')
  )
}

/** Why GitHub did not merge, or did not take the auto-merge, in words the user can act on. */
function mergeFailure(cause: unknown): Error {
  const error = cause instanceof Error ? cause : new Error(String(cause))
  const { message } = error
  if (/head.*(?:match|changed|modified|moved)|(?:commit|sha).*mismatch/i.test(message)) {
    return new Error(
      'The pull request head changed since you reviewed it. Review the latest commits before merging.',
    )
  }
  if (/is in (?:clean|unstable|has_hooks) status/i.test(message)) {
    return new Error(NOTHING_TO_WAIT_FOR)
  }
  if (/auto.?merge is not allowed/i.test(message)) {
    return new Error(
      'This repository does not merge pull requests by itself. Turn on “Allow auto-merge” in its GitHub settings.',
    )
  }
  return error
}

/** What GitHub's REST API adds to a refusal's headline. */
const RefusalSchema = z.object({
  errors: z.union([
    z.string(),
    z.array(z.union([z.string(), z.object({ message: z.string().optional() })])),
  ]),
})

/**
 * Why GitHub didn't do it, in words for the page. gh repeats only the headline of a refusal
 * ("Validation Failed (HTTP 422)"); the reasons are in the answer it prints.
 */
function refusal(cause: unknown): Error {
  if (!(cause instanceof GhError)) return cause instanceof Error ? cause : new Error(String(cause))
  const reasons = reasonsIn(cause.stdout)
  if (reasons.length > 0) return new Error(reasons.join(' '))
  // Without gh's marks and the name of the call it made.
  return new Error(
    cause.message.replace(/^(?:gh: |X |GraphQL: )+/, '').replace(/ \([a-z][A-Za-z.]*\)$/, ''),
  )
}

function reasonsIn(answer: string): string[] {
  let errors: z.infer<typeof RefusalSchema>['errors']
  try {
    errors = RefusalSchema.parse(JSON.parse(answer)).errors
  } catch {
    return []
  }
  const said = (typeof errors === 'string' ? [errors] : errors).flatMap((one) => {
    const text = (typeof one === 'string' ? one : (one.message ?? '')).trim()
    return text
      ? [`${text[0]!.toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`]
      : []
  })
  return [...new Set(said)]
}

/** Never `--silent`: that also keeps back why GitHub refused. */
async function runApiMutation(
  run: GhRunner,
  method: ApiMutation['method'],
  endpoint: string,
  input?: Record<string, JsonValue>,
): Promise<void> {
  if (input === undefined) {
    await run(['api', '--method', method, endpoint])
    return
  }

  await run(['api', '--method', method, endpoint, '--input', '-'], {
    stdin: JSON.stringify(input),
  })
}

/** GitHub takes user logins and bare team slugs in separate fields. */
function reviewerInput(names: string[]) {
  const reviewers = names.filter((name) => !name.includes('/'))
  const teams = names.flatMap((name) =>
    name.includes('/') ? [name.slice(name.indexOf('/') + 1)] : [],
  )
  return {
    ...(reviewers.length ? { reviewers } : {}),
    ...(teams.length ? { team_reviewers: teams } : {}),
  }
}

function directMetadataMutation(
  repository: string,
  number: number,
  action: UpdateMetadataAction,
): ApiMutation | undefined {
  const hasReviewers = action.addReviewers.length > 0 || action.removeReviewers.length > 0
  const hasAssignees = action.addAssignees.length > 0 || action.removeAssignees.length > 0
  const hasLabels = action.addLabels.length > 0 || action.removeLabels.length > 0
  const changedGroups = [
    action.baseRefName !== undefined,
    hasReviewers,
    hasAssignees,
    hasLabels,
    action.milestone !== undefined,
  ].filter(Boolean).length

  // The direct endpoints make the common one-click picker actions a single API call.
  // Keep gh pr edit as the atomic fallback for changes spanning multiple metadata groups.
  if (changedGroups !== 1) return undefined

  if (action.baseRefName !== undefined) {
    return {
      method: 'PATCH',
      endpoint: `repos/${repository}/pulls/${number}`,
      input: { base: action.baseRefName },
    }
  }

  if (hasReviewers) {
    if (action.addReviewers.length > 0 && action.removeReviewers.length === 0) {
      return {
        method: 'POST',
        endpoint: `repos/${repository}/pulls/${number}/requested_reviewers`,
        input: reviewerInput(action.addReviewers),
      }
    }
    if (action.removeReviewers.length > 0 && action.addReviewers.length === 0) {
      return {
        method: 'DELETE',
        endpoint: `repos/${repository}/pulls/${number}/requested_reviewers`,
        input: reviewerInput(action.removeReviewers),
      }
    }
    return undefined
  }

  if (hasAssignees) {
    if (action.addAssignees.length > 0 && action.removeAssignees.length === 0) {
      return {
        method: 'POST',
        endpoint: `repos/${repository}/issues/${number}/assignees`,
        input: { assignees: action.addAssignees },
      }
    }
    if (action.removeAssignees.length > 0 && action.addAssignees.length === 0) {
      return {
        method: 'DELETE',
        endpoint: `repos/${repository}/issues/${number}/assignees`,
        input: { assignees: action.removeAssignees },
      }
    }
    return undefined
  }

  if (hasLabels) {
    if (action.addLabels.length > 0 && action.removeLabels.length === 0) {
      return {
        method: 'POST',
        endpoint: `repos/${repository}/issues/${number}/labels`,
        input: { labels: action.addLabels },
      }
    }
    if (action.removeLabels.length === 1 && action.addLabels.length === 0) {
      return {
        method: 'DELETE',
        endpoint: `repos/${repository}/issues/${number}/labels/${encodeURIComponent(action.removeLabels[0]!)}`,
      }
    }
  }

  return undefined
}

async function optionalMetadataSource<T>(
  pending: Promise<{ items: T[]; truncated: boolean }>,
): Promise<MetadataSource<T>> {
  try {
    return { ...(await pending), unavailable: false }
  } catch {
    return { items: [], truncated: false, unavailable: true }
  }
}

function uniqueActors(values: ParsedRawActor[]): PullRequestMetadataOptions['reviewers'] {
  const actors = new Map<string, PullRequestMetadataOptions['reviewers'][number]>()
  for (const value of values) {
    const login = value.login?.trim()
    if (!login) continue
    const key = login.toLowerCase()
    if (!actors.has(key)) {
      actors.set(key, {
        login,
        isBot: value.is_bot === true || value.type === 'Bot' || login.endsWith('[bot]'),
      })
    }
  }
  return [...actors.values()].sort((left, right) => comparePullRequestText(left.login, right.login))
}

function uniqueMetadataLabels(
  values: ParsedRawMetadataLabel[],
): PullRequestMetadataOptions['labels'] {
  const labels = new Map<string, PullRequestMetadataOptions['labels'][number]>()
  for (const value of values) {
    const name = value.name?.trim()
    const color = value.color?.trim()
    if (!name || !color || !/^[0-9a-fA-F]{6}$/.test(color)) continue
    const key = name.toLowerCase()
    if (!labels.has(key)) {
      const description = value.description?.trim()
      labels.set(key, {
        name,
        color,
        ...(description
          ? {
              description: description,
            }
          : {}),
      })
    }
  }
  return [...labels.values()].sort((left, right) => comparePullRequestText(left.name, right.name))
}

function uniqueMetadataMilestones(
  values: ParsedRawMetadataMilestone[],
): PullRequestMetadataOptions['milestones'] {
  const milestones = new Map<number, PullRequestMetadataOptions['milestones'][number]>()
  for (const value of values) {
    const title = value.title?.trim()
    if (!title || !Number.isInteger(value.number) || (value.number ?? 0) < 1) continue
    if (!milestones.has(value.number!))
      milestones.set(value.number!, { number: value.number!, title })
  }
  return [...milestones.values()].sort((left, right) =>
    comparePullRequestText(left.title, right.title),
  )
}

/** Git refs are case-sensitive: `release` and `Release` are different branches. */
function uniqueStrings(values: string[]): string[] {
  const unique = new Set<string>()
  for (const value of values) {
    const trimmed = value.trim()
    if (trimmed) unique.add(trimmed)
  }
  return [...unique]
}

export function comparePullRequestText(left: string, right: string): number {
  return PULL_REQUEST_TEXT_COLLATOR.compare(left, right)
}

/** The only process boundary used by the feature; bodies always travel over stdin. */
export function runGh(args: string[], options: GhRunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    // Every target here is a github.com URL. An inherited GH_HOST would send the
    // bare API and search calls to another host. gh also runs git, in the
    // folder the server was started in unless it is told one, and a folder of the
    // user's gets git's messages in English: the reason is read from them.
    const child = spawnCli('gh', args, {
      env: {
        ...gitGuardEnvironment(),
        GH_HOST: 'github.com',
        ...(options.cwd ? { LC_ALL: 'C' } : {}),
      },
      ...(options.cwd ? { cwd: options.cwd } : {}),
    })
    let stdout = ''
    const binary: Buffer[] = []
    let stderr = ''
    let bytes = 0
    let settled = false
    const maxBytes = options.maxBytes ?? DEFAULT_OUTPUT_LIMIT
    const finish = (result: string | Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void killTree(child).then(() => {
        if (result instanceof Error) reject(result)
        else resolve(result)
      }, reject)
    }
    const timer = setTimeout(() => {
      finish(new Error(GITHUB_TIMEOUT_MESSAGE))
    }, options.timeoutMs ?? 30_000)

    if (options.encoding !== 'base64') child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string | Buffer) => {
      if (settled) return
      bytes += Buffer.byteLength(chunk)
      if (bytes > maxBytes) {
        finish(new Error('GitHub response was too large to display safely'))
        return
      }
      if (typeof chunk === 'string') stdout += chunk
      else binary.push(chunk)
    })
    child.stderr.on('data', (chunk: string) => {
      if (settled) return
      bytes += Buffer.byteLength(chunk)
      if (bytes > maxBytes) {
        finish(new Error('GitHub response was too large to display safely'))
        return
      }
      stderr += chunk
    })
    child.on('error', (error) => finish(error))
    child.stdin.on('error', () =>
      finish(new Error('GitHub CLI stopped accepting request input. Retry the action.')),
    )
    child.on('close', (code) => {
      if (code === 0)
        finish(options.encoding === 'base64' ? Buffer.concat(binary).toString('base64') : stdout)
      else
        finish(
          new GhError(
            firstUsefulLine(stderr) || firstUsefulLine(stdout) || 'GitHub CLI failed',
            stderr,
            options.encoding === 'base64' ? '' : stdout,
          ),
        )
    })
    child.stdin.end(options.stdin)
  })
}

export async function resolveProjectRepositories(
  paths: readonly string[],
): Promise<Map<string, string>> {
  const matches = new Map<string, string>()
  await Promise.all(
    paths.map(async (projectPath) => {
      try {
        const { stdout } = await runGit(['config', '--get', 'remote.origin.url'], {
          cwd: projectPath,
          timeoutMs: 5_000,
        })
        const repository = githubRepositoryFromRemote(stdout.trim())
        if (repository && !matches.has(repository.toLowerCase())) {
          matches.set(repository.toLowerCase(), projectPath)
        }
      } catch {
        // A configured project without a GitHub origin is a normal local project.
      }
    }),
  )
  return matches
}

export function githubRepositoryFromRemote(remote: string): string | undefined {
  const trimmed = remote.trim().replace(/\.git$/i, '')
  const scp = /^git@github\.com:([^/]+\/[^/]+)$/i.exec(trimmed)
  if (scp) return scp[1]
  try {
    const url = new URL(trimmed)
    if (url.hostname.toLowerCase() !== 'github.com') return undefined
    const repository = url.pathname.replace(/^\/+|\/+$/g, '')
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ? repository : undefined
  } catch {
    return undefined
  }
}

function normalizeSearchItem(
  raw: ParsedRawSearchCliItem,
  relationship: PullRequestListItem['relationship'],
): PullRequestListItem {
  return normalizeListItem(
    {
      id: requiredString(raw.id, 'id'),
      number: requiredNumber(raw.number, 'number'),
      title: requiredString(raw.title, 'title'),
      url: requiredString(raw.url, 'url'),
      state: requiredString(raw.state, 'state'),
      isDraft: raw.isDraft === true,
      updatedAt: requiredString(raw.updatedAt, 'updatedAt'),
      additions: 0,
      deletions: 0,
      comments: { totalCount: nonnegative(raw.commentsCount) },
      ...(!(raw.author === undefined) ? { author: raw.author } : {}),
      repository: {
        nameWithOwner: requiredString(raw.repository?.nameWithOwner, 'repository'),
      },
    },
    relationship,
  )
}

function normalizeListItem(
  raw: ParsedRawSearchNode,
  relationship: PullRequestListItem['relationship'],
): PullRequestListItem {
  const repository = requiredString(raw.repository?.nameWithOwner, 'repository')
  const reviewDecision = normalizeReviewDecision(raw.reviewDecision)
  return {
    id: requiredString(raw.id, 'id'),
    repository,
    number: requiredNumber(raw.number, 'number'),
    title: requiredString(raw.title, 'title'),
    url: requiredString(raw.url, 'url'),
    author: actor(raw.author),
    updatedAt: requiredString(raw.updatedAt, 'updatedAt'),
    isDraft: raw.isDraft === true,
    state: normalizeState(raw.state),
    additions: nonnegative(raw.additions),
    deletions: nonnegative(raw.deletions),
    commentsCount: nonnegative(raw.comments?.totalCount),
    headRefName: raw.headRefName ?? '',
    baseRefName: raw.baseRefName ?? '',
    ...(reviewDecision ? { reviewDecision } : {}),
    ...(raw.mergeStateStatus
      ? {
          mergeStateStatus: raw.mergeStateStatus,
        }
      : {}),
    relationship,
  }
}

function normalizeComment(raw: ParsedRawComment, viewerLogin: string): PullRequestComment {
  const url = raw.url ?? 'https://github.com/'
  const author = actor(raw.author)
  // Anchors are `#issuecomment-123` and, without a hyphen, `#discussion_r123`.
  const parsedDatabaseId = Number(/(?:issuecomment-|discussion_r)(\d+)/.exec(url)?.[1] ?? 0)
  const databaseId = raw.databaseId ?? (parsedDatabaseId || undefined)
  return {
    id: raw.id ?? `${author.login}:${raw.createdAt ?? ''}`,
    ...(databaseId ? { databaseId } : {}),
    author,
    body: raw.body ?? '',
    createdAt: requiredString(raw.createdAt, 'comment.createdAt'),
    ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {}),
    url,
    viewerDidAuthor: author.login.toLowerCase() === viewerLogin.toLowerCase(),
  }
}

function normalizeReview(raw: ParsedRawReview, viewerLogin: string): PullRequestReview {
  const author = actor(raw.author)
  return {
    id: raw.id ?? `${author.login}:${raw.submittedAt ?? ''}`,
    author,
    body: raw.body ?? '',
    state: normalizeReviewState(raw.state, false),
    submittedAt: requiredString(raw.submittedAt, 'review.submittedAt'),
    viewerDidAuthor: author.login.toLowerCase() === viewerLogin.toLowerCase(),
  }
}

function normalizeReviewThread(
  raw: ParsedRawReviewThread,
  viewerLogin: string,
): PullRequestReviewThread {
  const diffSide: PullRequestReviewThread['diffSide'] =
    raw.diffSide === 'LEFT' || raw.diffSide === 'RIGHT' ? raw.diffSide : undefined
  const startDiffSide: PullRequestReviewThread['startDiffSide'] =
    raw.startDiffSide === 'LEFT' || raw.startDiffSide === 'RIGHT' ? raw.startDiffSide : undefined
  const comments = (raw.comments?.nodes ?? []).map((comment) =>
    normalizeComment(comment, viewerLogin),
  )
  return {
    id: requiredString(raw.id, 'reviewThread.id'),
    path: requiredString(raw.path, 'reviewThread.path'),
    ...(raw.line ? { line: raw.line } : {}),
    ...(raw.startLine ? { startLine: raw.startLine } : {}),
    ...(raw.originalLine ? { originalLine: raw.originalLine } : {}),
    ...(raw.originalStartLine
      ? {
          originalStartLine: raw.originalStartLine,
        }
      : {}),
    ...(diffSide ? { diffSide: diffSide } : {}),
    ...(startDiffSide
      ? {
          startDiffSide: startDiffSide,
        }
      : {}),
    resolved: raw.isResolved === true,
    outdated: raw.isOutdated === true,
    comments,
    ...((raw.comments?.totalCount ?? 0) > comments.length ? { commentsTruncated: true } : {}),
  }
}

function normalizeCheck(raw: ParsedRawCheck): PullRequestDetail['checks'][number] {
  const checkRun = raw.__typename === 'CheckRun'
  const name = checkRun ? raw.name : raw.context
  const detailsUrl = checkRun ? raw.detailsUrl : raw.targetUrl
  return {
    name: name || 'Check',
    ...(raw.workflowName ? { workflowName: raw.workflowName } : {}),
    state: checkState(raw),
    ...(detailsUrl && isUrl(detailsUrl) ? { detailsUrl } : {}),
    ...(raw.startedAt ? { startedAt: raw.startedAt } : {}),
    ...(raw.completedAt ? { completedAt: raw.completedAt } : {}),
  }
}

function normalizeFile(raw: z.infer<typeof RawFileSchema>): PullRequestFile {
  const status = raw.status
  const validStatus =
    status === 'added' ||
    status === 'removed' ||
    status === 'modified' ||
    status === 'renamed' ||
    status === 'copied' ||
    status === 'changed' ||
    status === 'unchanged'
      ? status
      : 'modified'
  const blobUrl = raw.blob_url && isUrl(raw.blob_url) ? raw.blob_url : undefined
  return {
    sha: requiredString(raw.sha, 'file.sha'),
    path: requiredString(raw.filename, 'file.filename'),
    ...(raw.previous_filename === undefined ? {} : { previousPath: raw.previous_filename }),
    status: validStatus,
    additions: nonnegative(raw.additions),
    deletions: nonnegative(raw.deletions),
    changes: nonnegative(raw.changes),
    ...(raw.patch === undefined ? {} : { patch: raw.patch }),
    ...(blobUrl ? { blobUrl } : {}),
  }
}

function mergeReviewers(
  requested: PullRequestDetail['requestedReviewers'],
  reviews: PullRequestReview[],
): PullRequestReviewer[] {
  const byLogin = new Map<string, PullRequestReviewer>()
  for (const review of reviews) {
    const key = review.author.login.toLowerCase()
    const existing = byLogin.get(key)
    if (!existing || supersedes(review, existing)) {
      byLogin.set(key, {
        actor: review.author,
        state: review.state,
        submittedAt: review.submittedAt,
      })
    }
  }
  // reviewRequests is GitHub's current pending state. It must win over an
  // older submitted review when someone was re-requested after new commits.
  for (const actorValue of requested) {
    byLogin.set(actorValue.login.toLowerCase(), { actor: actorValue, state: 'REQUESTED' })
  }
  return [...byLogin.values()]
}

/**
 * Whether a review replaces the one already shown for its author.
 *
 * GitHub keeps a reviewer's latest opinion: a comment-only review (every reply
 * to a review thread is one) does not cancel an approval or a change request,
 * so it only wins over another comment.
 */
function supersedes(review: PullRequestReview, existing: PullRequestReviewer): boolean {
  const opinionated = isOpinionatedReview(review.state)
  const existingOpinionated = isOpinionatedReview(existing.state)
  if (opinionated !== existingOpinionated) return opinionated
  return (
    existing.submittedAt === undefined ||
    Date.parse(review.submittedAt) >= Date.parse(existing.submittedAt)
  )
}

function isOpinionatedReview(state: PullRequestReviewer['state']): boolean {
  return state !== 'COMMENTED' && state !== 'PENDING'
}

function normalizeAutoMerge(
  raw: ParsedRawPullRequest['autoMergeRequest'],
): Pick<PullRequestDetail, 'autoMerge'> | null {
  if (!raw?.mergeMethod) return null
  const mergeMethod = raw.mergeMethod.toUpperCase()
  if (mergeMethod !== 'MERGE' && mergeMethod !== 'REBASE' && mergeMethod !== 'SQUASH') return null
  return {
    autoMerge: {
      mergeMethod,
      ...(raw.enabledAt ? { enabledAt: raw.enabledAt } : {}),
      ...(raw.enabledBy ? { enabledBy: actor(raw.enabledBy) } : {}),
    },
  }
}

/** Teams are named `org/slug`, which no user login can collide with. */
function reviewRequestActor(raw: ParsedRawActor, owner: string): PullRequestDetail['author'] {
  if (raw.__typename !== 'Team' || !raw.slug) return actor(raw)
  return { login: raw.slug.includes('/') ? raw.slug : `${owner}/${raw.slug}`, isBot: false }
}

function actor(raw: ParsedRawActor | null | undefined): PullRequestDetail['author'] {
  const login = raw?.login || raw?.slug || raw?.name || 'ghost'
  // GitHub's own answer wins; the login is only a guess for when it gives none.
  return { login, isBot: raw?.is_bot ?? /(?:\[bot\]|bot$)/i.test(login) }
}

export function normalizeState(state: string | undefined): PullRequestListItem['state'] {
  const normalized = state?.toUpperCase()
  if (normalized === 'CLOSED' || normalized === 'MERGED') return normalized
  return 'OPEN'
}

function normalizeMergeable(value: string | undefined): PullRequestDetail['mergeable'] {
  if (value === 'MERGEABLE' || value === 'CONFLICTING') return value
  return 'UNKNOWN'
}

export function normalizeReviewDecision(
  value: string | null | undefined,
): PullRequestListItem['reviewDecision'] {
  if (value === 'APPROVED' || value === 'CHANGES_REQUESTED' || value === 'REVIEW_REQUIRED') {
    return value
  }
  return undefined
}

function normalizeReviewState(value: string | undefined, requested: true): PullRequestReviewState
function normalizeReviewState(
  value: string | undefined,
  requested: false,
): Exclude<PullRequestReviewState, 'REQUESTED'>
function normalizeReviewState(
  value: string | undefined,
  requested: boolean,
): PullRequestReviewState {
  if (requested) return 'REQUESTED'
  if (
    value === 'APPROVED' ||
    value === 'CHANGES_REQUESTED' ||
    value === 'COMMENTED' ||
    value === 'DISMISSED' ||
    value === 'PENDING'
  ) {
    return value
  }
  return 'COMMENTED'
}

export function checkState(raw: ParsedRawCheck): PullRequestDetail['checks'][number]['state'] {
  const value = (raw.conclusion || raw.state || raw.status || '').toUpperCase()
  if (value === 'SUCCESS') return 'success'
  if (
    value === 'FAILURE' ||
    value === 'ERROR' ||
    value === 'TIMED_OUT' ||
    value === 'ACTION_REQUIRED' ||
    value === 'STARTUP_FAILURE'
  ) {
    return 'failure'
  }
  if (value === 'CANCELLED') return 'cancelled'
  if (value === 'SKIPPED') return 'skipped'
  // A check with any conclusion has finished, even one GitHub adds later.
  if (value === 'NEUTRAL' || value === 'STALE' || raw.conclusion) return 'neutral'
  return 'pending'
}

function parseJson<T>(output: string, label: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(output))
  } catch {
    throw new Error(`GitHub returned invalid ${label} data`)
  }
}

function requiredString(value: string | null | undefined, field: string): string {
  if (!value) {
    throw new Error(`GitHub response is missing ${field}`)
  }
  return value
}

function requiredNumber(value: number | undefined, field: string): number {
  if (value === undefined || !Number.isFinite(value)) {
    throw new Error(`GitHub response is missing ${field}`)
  }
  return value
}

function nonnegative(value: number | null | undefined): number {
  return value !== null && value !== undefined && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0
}

function isUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function appendFlags(args: string[], flag: string, values: readonly string[]): void {
  for (const value of values) args.push(flag, value)
}

function pullRequestUrl(repository: string, number: number): string {
  return `https://github.com/${repository}/pull/${number}`
}

function targetKey(repository: string, number: number): string {
  return `${repository.toLowerCase()}#${number}`
}

function sortedProjectKey(paths: readonly string[]): string {
  return [...paths].sort().join('\u0000')
}

/** GitHub's edge answers 502 or 504 when a request runs past its time limit. */
function isGatewayTimeout(error: unknown): boolean {
  return error instanceof Error && /\bHTTP 50[24]\b/.test(error.message)
}

/** GitHub, or gh waiting on it, did not answer in time. */
function searchTimedOut(error: unknown): boolean {
  return (
    isGatewayTimeout(error) || (error instanceof Error && error.message === GITHUB_TIMEOUT_MESSAGE)
  )
}

const GITHUB_TIMEOUT_MESSAGE = 'GitHub did not respond in time'

/**
 * Whether gh failed because nobody is signed in: no token at all ("… please run: gh auth
 * login") or one GitHub refuses ("gh: Bad credentials (HTTP 401)", as gh says it).
 */
function signedOut(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /gh auth login|HTTP 401|not logged in/i.test(message)
}

function firstUsefulLine(value: string): string {
  return (
    value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  )
}

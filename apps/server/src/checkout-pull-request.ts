import {
  CheckoutPullRequestSchema,
  type CheckoutPullRequest,
  type CheckoutPullRequestResult,
  type CheckoutPullRequestUnavailable,
  type PullRequestAccount,
  type PullRequestChecksSummary,
  type PullRequestCreate,
  type PullRequestCreateResult,
  type PullRequestTarget,
} from '@harness/contracts'
import { GitError, runGit as startGit } from '@harness/proc/git'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import { linkOf, linkSettings, parseSettings, remoteUrl, type BranchLink } from './branch-link.js'
import {
  checkState,
  GhError,
  githubRepositoryFromRemote,
  normalizeReviewDecision,
  normalizeState,
  RawCheckSchema,
  runGh,
  type GhRunner,
} from './pull-requests.js'
import { CHECKOUT_TIMEOUT_MS, formatSwitchBranchError } from './workspace.js'

const LOOKUP_TTL_MS = 60_000
/** A lookup that timed out or broke is retried sooner than an answer is refreshed. */
const FAILED_TTL_MS = 15_000
const LOOKUP_CACHE_LIMIT = 64
/** How long the remote's default branch, asked when origin/HEAD is missing, is trusted. */
const REMOTE_DEFAULT_TTL_MS = 10 * 60_000
/** How long what GitHub said of a repository being a fork is trusted: that hardly ever changes. */
const FORK_TTL_MS = 60 * 60_000
const CHECKOUT_LIMIT = 256
const GIT_TIMEOUT_MS = 5_000
// The first gh process on a busy Windows machine took over 15 s; the pull
// request list allows the same 30 s.
const GH_TIMEOUT_MS = 30_000
// Creating also resolves the head and base on GitHub before it answers.
const CREATE_TIMEOUT_MS = 60_000
const PULL_REQUEST_URL = /https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/g
const HEADS = 'refs/heads/'
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD'
const ORIGIN_BRANCHES = 'refs/remotes/origin/'
const LOOKUP_FIELDS = [
  'number',
  'title',
  'url',
  'state',
  'isDraft',
  'reviewDecision',
  'statusCheckRollup',
  'headRefName',
  'baseRefName',
  'isCrossRepository',
  'headRefOid',
  'headRepositoryOwner',
].join(',')
/** Every fork's branch of the same name is among them, so the own one may come late. */
const LOOKUP_LIMIT = 30

/** One git command's exit code and output. Never throws; a spawn failure is code -1. */
export type GitRunner = (cwd: string, args: string[]) => Promise<{ code: number; stdout: string }>

type Tracking = {
  headOid?: string | null
  defaultBranch?: string
  upstream?: string
  ahead?: number
}

/** Where a repository's pull requests go when it is a fork: the one it was forked from. */
type Target = NonNullable<CheckoutPullRequestResult['target']>
/** `known`: the answer, once it is there. */
type AskedTarget = { expiresAt: number; value: Promise<Target | undefined>; known?: Target }

type CheckoutGit =
  | ({ reason: CheckoutPullRequestUnavailable; branch?: string } & Tracking)
  | ({ branch: string; repository: string; link?: BranchLink } & Tracking)

/** The branch a pull request comes from and the repository that is in, or its own number. */
type Head = { repository: string; branch: string } | { repository: string; pull: number }

type Lookup =
  /** `head`: the commit GitHub has at the end of its branch. */
  | { pullRequest?: CheckoutPullRequest; head?: string; fetchedAt: number }
  | { reason: 'gh_missing' | 'signed_out' | 'failed'; fetchedAt: number }

/** What `gh repo view --json defaultBranchRef` printed (captured 2026-10-17). */
const RawRepositorySchema = z.object({
  defaultBranchRef: z.object({ name: z.string().min(1) }),
})

const RawLookupItemSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().optional(),
  url: z.string().optional(),
  state: z.string().optional(),
  isDraft: z.boolean().optional(),
  reviewDecision: z.string().nullable().optional(),
  statusCheckRollup: z.array(RawCheckSchema).nullable().optional(),
  headRefName: z.string().optional(),
  baseRefName: z.string().optional(),
  isCrossRepository: z.boolean().optional(),
  headRefOid: z.string().optional(),
  headRepositoryOwner: z.object({ login: z.string() }).nullable().optional(),
})
type RawLookupItem = z.infer<typeof RawLookupItemSchema>

/** What `gh repo view --json isFork,parent` printed for a fork (captured 2026-12-23, gh 2.83.2). */
const RawForkSchema = z.object({
  isFork: z.boolean(),
  parent: z.object({ name: z.string(), owner: z.object({ login: z.string() }) }).nullable(),
})

/**
 * The pull request whose head is a chat checkout's branch, for the header chip.
 *
 * Git is read on every call, so a branch switch shows at once. The GitHub
 * lookup is cached per repository and branch for a minute and shared by
 * concurrent callers; a finished turn or a pull-request action drops the entry
 * so the next read sees what the agent or the user just did. Nothing polls.
 */
export class CheckoutPullRequests {
  readonly #run: GhRunner
  readonly #git: GitRunner
  readonly #account: (refresh: boolean) => Promise<PullRequestAccount>
  readonly #now: () => number
  #lookups = new Map<string, { expiresAt: number; value: Lookup }>()
  #inFlight = new Map<string, Promise<Lookup>>()
  /** The lookup key each checkout last resolved to, so a turn can drop it. */
  #keyByCheckout = new Map<string, string>()
  /** The remote's default branch per checkout, for checkouts git has no origin/HEAD in. */
  #remoteDefaults = new Map<string, { expiresAt: number; value: Promise<string | undefined> }>()
  /** What each repository is a fork of. */
  #targets = new Map<string, AskedTarget>()

  constructor(options: {
    account: (refresh: boolean) => Promise<PullRequestAccount>
    run?: GhRunner
    git?: GitRunner
    now?: () => number
  }) {
    this.#account = options.account
    this.#run = options.run ?? runGh
    this.#git = options.git ?? runGit
    this.#now = options.now ?? Date.now
  }

  async forCheckout(checkout: string, refresh = false): Promise<CheckoutPullRequestResult> {
    const git = await this.#withDefault(checkout, await readCheckoutGit(checkout, this.#git))
    // What git knows is reported even when GitHub cannot be asked, so the
    // Review tab can still offer a push.
    const known = {
      ...(git.headOid === undefined ? {} : { headOid: git.headOid }),
      ...(git.branch ? { branch: git.branch } : {}),
      ...('repository' in git ? { repository: git.repository } : {}),
      ...(git.defaultBranch ? { defaultBranch: git.defaultBranch } : {}),
      ...(git.upstream ? { upstream: git.upstream } : {}),
      ...(git.ahead === undefined ? {} : { ahead: git.ahead }),
    }
    const into = () => {
      const target = 'repository' in git ? this.#knownTarget(git.repository) : undefined
      return target ? { target } : {}
    }
    if ('reason' in git) {
      return { available: false, reason: git.reason, ...known, fetchedAt: this.#now() }
    }

    const { branch, repository, defaultBranch, link } = git
    // The default branch never has a pull request of its own. Where a new branch's would go is
    // asked meanwhile; only a fresh read waits for it, which Ship's form asks for to say it.
    if (branch === defaultBranch && !link) {
      const asked = this.#target(repository).catch(() => undefined)
      if (refresh) await asked
      return { available: true, ...known, ...into(), fetchedAt: this.#now() }
    }

    const head = headOf(repository, branch, link)
    const key = lookupKey(repository, head)
    this.#rememberCheckout(checkout, key)
    const lookup = await this.#lookup(key, repository, head, refresh)
    const followed = link ? await this.#followed(checkout, link, lookup) : {}
    if ('reason' in lookup) {
      return {
        available: false,
        reason: lookup.reason,
        ...known,
        ...followed,
        ...into(),
        fetchedAt: lookup.fetchedAt,
      }
    }
    return {
      available: true,
      ...known,
      ...followed,
      ...into(),
      ...(lookup.pullRequest ? { pullRequest: lookup.pullRequest } : {}),
      fetchedAt: lookup.fetchedAt,
    }
  }

  /**
   * What a branch follows that git keeps no copy of: a fork by its address, or a pull request's
   * own head. How far ahead it is counts from the commit GitHub reports, when that is here.
   */
  async #followed(checkout: string, link: BranchLink, lookup: Lookup): Promise<Tracking> {
    const upstream =
      link.pull !== undefined
        ? `pull request #${link.pull}`
        : link.address !== undefined && link.repository
          ? `${ownerOf(link.repository)}:${link.branch}`
          : undefined
    if (!upstream) return {}
    const head = 'reason' in lookup ? undefined : lookup.head
    if (!head || !/^[0-9a-f]{40,64}$/.test(head)) return { upstream }
    const counted = await this.#git(checkout, ['rev-list', '--count', `${head}..HEAD`])
    const ahead = counted.code === 0 ? Number.parseInt(counted.stdout, 10) : Number.NaN
    return Number.isNaN(ahead) ? { upstream } : { upstream, ahead }
  }

  /**
   * Put a pull request's branch into a folder, as `gh pr checkout` does: it fetches the branch,
   * from a fork too, and switches to it. gh names the local branch, which is not always the
   * pull request's own name, so what the folder is on afterwards is read back.
   */
  async checkout(
    folder: string,
    { repository, number }: PullRequestTarget,
  ): Promise<{ branch: string }> {
    // Started in a folder that is gone, gh would read as missing itself.
    if (!existsSync(folder)) throw new Error(`${folder} is gone (moved or deleted).`)
    await this.#run(['pr', 'checkout', String(number), '--repo', repository], {
      cwd: folder,
      timeoutMs: CHECKOUT_TIMEOUT_MS,
    }).catch((error: unknown) => {
      throw checkoutFailure(error, number)
    })
    const head = await this.#git(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    return { branch: head.stdout.trim() || `pull request #${number}` }
  }

  /**
   * Open a pull request from the checkout's pushed branch into `base`, else
   * the repository's default branch. A fork's goes to the repository it was
   * forked from: one inside the fork reaches nobody. That one is someone
   * else's, so the request has to name it: a form that did not know of it
   * opens nothing. gh gets the title as one line and the body on stdin; the
   * lookup for that branch is dropped either way, so the next read shows the
   * new pull request or the one that already existed.
   */
  async create(
    checkout: string,
    request: PullRequestCreate & {
      expectedCheckout?: { branch: string; headOid: string | null } | undefined
    },
  ): Promise<PullRequestCreateResult> {
    const git = await this.#withDefault(checkout, await readCheckoutGit(checkout, this.#git))
    if ('reason' in git) throw new Error(CREATE_REFUSALS[git.reason])
    const { branch, repository } = git
    const sameBranch = () =>
      new Error(`A pull request needs a branch other than ${branch}. Switch branches first.`)
    if (branch === (request.base ?? git.defaultBranch) && !this.#knownTarget(repository))
      throw sameBranch()
    // gh looks for the head by name, which is the pushed branch only when origin
    // holds it under the same name.
    if (git.upstream !== `origin/${branch}`) {
      throw new Error('Push the branch before opening a pull request.')
    }

    const key = lookupKey(repository, { repository, branch })
    try {
      // Not knowing is no reason to guess: the wrong one is opened in public.
      const target = await this.#target(repository)
      const into = target?.repository ?? repository
      const told = request.repository ?? repository
      if (into.toLowerCase() !== told.toLowerCase()) {
        throw new Error(
          `This pull request would go to ${into}, not to ${told}. Nothing was opened. Create it if you want it there.`,
        )
      }
      // Without --base, gh reads a merge-base setting from whatever repository
      // the server happens to run in.
      const base =
        request.base ??
        (target ? target.defaultBranch : git.defaultBranch) ??
        (await this.#defaultBranch(into))
      if (base === branch && !target) throw sameBranch()
      if (request.expectedCheckout) {
        const now = await readCheckoutGit(checkout, this.#git)
        if (
          now.branch !== request.expectedCheckout.branch ||
          now.branch !== branch ||
          now.headOid !== request.expectedCheckout.headOid ||
          now.upstream !== git.upstream ||
          now.ahead !== 0 ||
          !('repository' in now) ||
          now.repository !== repository
        )
          throw new Error('The checkout changed. Review it again before opening a pull request.')
      }
      const output = await this.#run(
        [
          'pr',
          'create',
          `--repo=${into}`,
          `--head=${target ? `${ownerOf(repository)}:${branch}` : branch}`,
          `--base=${base}`,
          `--title=${request.title.replace(/\s+/g, ' ').trim()}`,
          '--body-file=-',
          ...(request.draft ? ['--draft'] : []),
        ],
        { stdin: request.body, timeoutMs: CREATE_TIMEOUT_MS },
      ).catch((error: unknown) => {
        throw createFailure(error, branch, base)
      })
      // gh prints the new pull request's URL; a terminal would get more text first.
      const created = [...output.matchAll(PULL_REQUEST_URL)].at(-1)
      if (!created?.[1] || !created[2]) {
        throw new Error('GitHub CLI did not report the new pull request. Check it on GitHub.')
      }
      return { repository: created[1], number: Number(created[2]), url: created[0] }
    } finally {
      this.#drop(key)
    }
  }

  /**
   * Git writes origin/HEAD on clone, not after `git init` + `git remote add` + `git push -u`.
   * Without it nobody could tell the default branch, and Ship would push straight to it. So
   * the remote is asked once (`git ls-remote --symref`, which needs no gh; else gh for a
   * GitHub repository), each bounded by its timeout, and the answer kept per checkout.
   */
  async #withDefault(checkout: string, git: CheckoutGit): Promise<CheckoutGit> {
    if (git.defaultBranch || !git.branch) return git
    if ('reason' in git && git.reason !== 'no_remote') return git
    const now = this.#now()
    let cached = this.#remoteDefaults.get(checkout)
    if (!cached || cached.expiresAt <= now) {
      const repository = 'repository' in git ? git.repository : undefined
      const value = this.#askRemoteDefault(checkout, repository)
      const entry = { expiresAt: now + REMOTE_DEFAULT_TTL_MS, value }
      cached = entry
      this.#remoteDefaults.set(checkout, entry)
      if (this.#remoteDefaults.size > CHECKOUT_LIMIT) {
        this.#remoteDefaults.delete(this.#remoteDefaults.keys().next().value!)
      }
      // An unanswered question is asked again sooner than an answer.
      void value.then((name) => {
        if (!name && this.#remoteDefaults.get(checkout) === entry)
          entry.expiresAt = this.#now() + FAILED_TTL_MS
      })
    }
    const defaultBranch = await cached.value
    return defaultBranch ? { ...git, defaultBranch } : git
  }

  async #askRemoteDefault(checkout: string, repository: string | undefined) {
    // Never a credential window for a question nobody asked: a remote that wants a sign-in answers no.
    const listed = await this.#git(checkout, [
      '-c',
      'credential.interactive=false',
      'ls-remote',
      '--symref',
      'origin',
      'HEAD',
    ])
    if (listed.code === 0) {
      const name = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(listed.stdout)?.[1]
      if (name) return name
    }
    if (!repository) return undefined
    return this.#defaultBranch(repository).catch(() => undefined)
  }

  /** What `repository` is a fork of, asked of GitHub once an hour; it fails when GitHub doesn't say. */
  #target(repository: string): Promise<Target | undefined> {
    const key = repository.toLowerCase()
    const now = this.#now()
    const cached = this.#targets.get(key)
    if (cached && cached.expiresAt > now) return cached.value
    const entry: AskedTarget = {
      expiresAt: now + FORK_TTL_MS,
      value: this.#askTarget(repository),
      // What it was an hour ago, until the answer is there.
      ...(cached?.known ? { known: cached.known } : {}),
    }
    this.#targets.delete(key)
    this.#targets.set(key, entry)
    if (this.#targets.size > CHECKOUT_LIMIT) {
      this.#targets.delete(this.#targets.keys().next().value!)
    }
    entry.value.then(
      (target) => {
        if (target) entry.known = target
        else delete entry.known
      },
      () => {
        entry.expiresAt = this.#now() + FAILED_TTL_MS
      },
    )
    return entry.value
  }

  #knownTarget(repository: string): Target | undefined {
    return this.#targets.get(repository.toLowerCase())?.known
  }

  async #askTarget(repository: string): Promise<Target | undefined> {
    const output = await this.#run(['repo', 'view', repository, '--json', 'isFork,parent'], {
      timeoutMs: GH_TIMEOUT_MS,
    })
    const parsed = RawForkSchema.safeParse(parseJsonOrUndefined(output))
    if (!parsed.success) throw new Error(`GitHub did not say whether ${repository} is a fork.`)
    const { isFork, parent } = parsed.data
    if (!isFork || !parent) return undefined
    const from = `${parent.owner.login}/${parent.name}`
    const defaultBranch = await this.#defaultBranch(from).catch(() => undefined)
    return { repository: from, ...(defaultBranch ? { defaultBranch } : {}) }
  }

  async #defaultBranch(repository: string): Promise<string> {
    const output = await this.#run(['repo', 'view', repository, '--json', 'defaultBranchRef'], {
      timeoutMs: GH_TIMEOUT_MS,
    })
    const parsed = RawRepositorySchema.safeParse(parseJsonOrUndefined(output))
    if (!parsed.success)
      throw new Error(`GitHub did not say which branch ${repository} merges into.`)
    return parsed.data.defaultBranchRef.name
  }

  /** A turn finished in this checkout: its agent may have pushed or opened a pull request. */
  invalidateCheckout(checkout: string): void {
    const key = this.#keyByCheckout.get(checkout)
    if (key !== undefined) this.#drop(key)
  }

  /** A pull-request action changed state, review or checks somewhere in this repository. */
  invalidateRepository(repository: string): void {
    const changed = repository.toLowerCase()
    for (const key of [...this.#lookups.keys(), ...this.#inFlight.keys()]) {
      const origin = key.slice(0, key.indexOf('\u0000'))
      if (origin === changed || this.#knownTarget(origin)?.repository.toLowerCase() === changed)
        this.#drop(key)
    }
  }

  #drop(key: string): void {
    this.#lookups.delete(key)
    // A lookup already running may have read GitHub before the change.
    this.#inFlight.delete(key)
  }

  #rememberCheckout(checkout: string, key: string): void {
    this.#keyByCheckout.delete(checkout)
    this.#keyByCheckout.set(checkout, key)
    if (this.#keyByCheckout.size > CHECKOUT_LIMIT) {
      const oldest = this.#keyByCheckout.keys().next().value
      if (oldest !== undefined) this.#keyByCheckout.delete(oldest)
    }
  }

  #lookup(key: string, repository: string, head: Head, refresh: boolean): Promise<Lookup> {
    const now = this.#now()
    const cached = this.#lookups.get(key)
    if (cached && cached.expiresAt <= now) this.#lookups.delete(key)
    else if (cached && !refresh) return Promise.resolve(cached.value)
    const existing = this.#inFlight.get(key)
    if (existing) return existing

    const pending = this.#findAnywhere(repository, head)
      .then((value) => {
        if (this.#inFlight.get(key) === pending) {
          const settledAt = this.#now()
          const ttl = 'reason' in value && value.reason === 'failed' ? FAILED_TTL_MS : LOOKUP_TTL_MS
          this.#lookups.delete(key)
          this.#lookups.set(key, { value, expiresAt: settledAt + ttl })
          for (const [cachedKey, entry] of this.#lookups) {
            if (entry.expiresAt <= settledAt) this.#lookups.delete(cachedKey)
          }
          while (this.#lookups.size > LOOKUP_CACHE_LIMIT) {
            const oldest = this.#lookups.keys().next().value
            if (oldest === undefined) break
            this.#lookups.delete(oldest)
          }
        }
        return value
      })
      .finally(() => {
        if (this.#inFlight.get(key) === pending) this.#inFlight.delete(key)
      })
    this.#inFlight.set(key, pending)
    return pending
  }

  /** The branch's pull request, in the repository origin was forked from before origin itself. */
  async #findAnywhere(origin: string, head: Head): Promise<Lookup> {
    if ('pull' in head) return this.#readGitHub(head.repository, head)
    const [here, target] = await Promise.all([
      this.#readGitHub(origin, head),
      this.#target(origin).catch(() => undefined),
    ])
    if (!target) return here
    const there = await this.#readGitHub(target.repository, head)
    const found = (one: Lookup) => ('reason' in one ? undefined : one.pullRequest)
    const best = [there, here].find((one) => found(one)?.state === 'OPEN')
    // Neither open: the newest closed one, else why the place that counts gave no answer.
    return best ?? (found(there) || !found(here) ? there : here)
  }

  async #readGitHub(repository: string, head: Head): Promise<Lookup> {
    let output: string
    try {
      output = await this.#run(
        'pull' in head
          ? ['pr', 'view', String(head.pull), '--repo', repository, '--json', LOOKUP_FIELDS]
          : [
              'pr',
              'list',
              '--repo',
              repository,
              '--head',
              head.branch,
              '--state',
              'all',
              '--limit',
              String(LOOKUP_LIMIT),
              '--json',
              LOOKUP_FIELDS,
            ],
        { timeoutMs: GH_TIMEOUT_MS },
      )
    } catch {
      // Ask why only on failure, so a working lookup costs one gh process.
      const account = await this.#account(true).catch(() => undefined)
      const reason =
        account?.available === false
          ? 'gh_missing'
          : account?.authenticated === false
            ? 'signed_out'
            : 'failed'
      return { reason, fetchedAt: this.#now() }
    }

    const fetchedAt = this.#now()
    let items: RawLookupItem[]
    try {
      const parsed: unknown = JSON.parse(output)
      items = z.array(RawLookupItemSchema).parse('pull' in head ? [parsed] : parsed)
    } catch {
      return { reason: 'failed', fetchedAt }
    }
    const own = items.filter((item) => isFrom(item, repository, head))
    // gh lists the newest first; an open pull request wins over older closed ones.
    const raw = own.find((item) => normalizeState(item.state) === 'OPEN') ?? own[0]
    if (!raw) return { fetchedAt }
    const reviewDecision = normalizeReviewDecision(raw.reviewDecision)
    const pullRequest = CheckoutPullRequestSchema.safeParse({
      repository: repositoryFromPullRequestUrl(raw.url) ?? repository,
      number: raw.number,
      title: raw.title ?? '',
      url: raw.url,
      state: normalizeState(raw.state),
      isDraft: raw.isDraft === true,
      ...(reviewDecision ? { reviewDecision } : {}),
      checks: foldChecks(raw.statusCheckRollup),
      headRefName: raw.headRefName || ('branch' in head ? head.branch : ''),
      ...(raw.baseRefName ? { baseRefName: raw.baseRefName } : {}),
    })
    if (!pullRequest.success) return { reason: 'failed', fetchedAt }
    return {
      pullRequest: pullRequest.data,
      ...(raw.headRefOid ? { head: raw.headRefOid } : {}),
      fetchedAt,
    }
  }
}

/**
 * gh's --head matches the branch name in any fork too, so a stranger's pull request from their
 * own "main" would otherwise land on this checkout. One into another repository than the
 * branch's own counts only from the branch's owner.
 */
function isFrom(item: RawLookupItem, into: string, head: Head): boolean {
  if ('pull' in head) return item.number === head.pull
  if (into.toLowerCase() === head.repository.toLowerCase()) return item.isCrossRepository !== true
  return (
    item.isCrossRepository === true &&
    item.headRepositoryOwner?.login.toLowerCase() === ownerOf(head.repository).toLowerCase() &&
    item.headRefName === head.branch
  )
}

const ownerOf = (repository: string) => repository.split('/')[0] ?? ''

const headOf = (origin: string, branch: string, link: BranchLink | undefined): Head =>
  link?.pull !== undefined
    ? { repository: link.repository ?? origin, pull: link.pull }
    : link?.repository && link.branch
      ? { repository: link.repository, branch: link.branch }
      : { repository: origin, branch }

/** Branch, upstream and GitHub repository of a checkout, or why there is none. */
export async function readCheckoutGit(cwd: string, git: GitRunner): Promise<CheckoutGit> {
  const head = await git(cwd, ['symbolic-ref', '--quiet', 'HEAD'])
  // symbolic-ref exits 1 for a detached HEAD and 128 outside a repository.
  if (head.code === 1) return { reason: 'detached' }
  if (head.code === 128) return { reason: 'not_git' }
  if (head.code !== 0) return { reason: 'failed' }
  const ref = head.stdout.trim()
  if (!ref.startsWith(HEADS)) return { reason: 'detached' }
  const branch = ref.slice(HEADS.length)

  const [refs, config] = await Promise.all([
    git(cwd, [
      'for-each-ref',
      '--format=%(refname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(symref)%00%(objectname)',
      ref,
      ORIGIN_HEAD,
    ]),
    git(cwd, linkSettings(branch)),
  ])
  if (refs.code !== 0) return { reason: 'failed', branch }

  let branchLine: string[] | undefined
  let defaultBranch: string | undefined
  for (const line of refs.stdout.split(/\r?\n/)) {
    const fields = line.split('\u0000')
    if (fields[0] === ref) branchLine = fields
    else if (fields[0] === ORIGIN_HEAD && fields[3]?.startsWith(ORIGIN_BRANCHES)) {
      defaultBranch = fields[3].slice(ORIGIN_BRANCHES.length)
    }
  }
  // HEAD names a branch that has no commit yet.
  if (!branchLine) return { reason: 'no_branch', branch, headOid: null }

  const upstream = branchLine[1]
  const track = branchLine[2] ?? ''
  // A gone upstream was deleted on the remote; the branch needs a push again.
  const tracked = upstream && track !== 'gone' ? upstream : undefined
  const tracking = {
    ...(branchLine[4] ? { headOid: branchLine[4] } : {}),
    ...(defaultBranch ? { defaultBranch } : {}),
    ...(tracked ? { upstream: tracked, ahead: Number(/\bahead (\d+)/.exec(track)?.[1] ?? 0) } : {}),
  }
  const settings = parseSettings(config.stdout)
  const repository = githubRepositoryFromRemote(remoteUrl(settings, 'origin') ?? '')
  // A branch tracking another host can still be pushed, just not looked up on GitHub.
  if (!repository) return { reason: 'no_remote', branch, ...tracking }
  const link = linkOf(settings, branch)
  // A fork's own main may follow the original's: that is still the default branch.
  const elsewhere =
    link.pull !== undefined ||
    (link.repository !== undefined &&
      link.repository.toLowerCase() !== repository.toLowerCase() &&
      (link.address !== undefined || branch !== defaultBranch))
  return { branch, repository, ...tracking, ...(elsewhere ? { link } : {}) }
}

/** All checks folded into one word, the way GitHub's own status icon reads. */
export function foldChecks(
  rollup: ReadonlyArray<z.infer<typeof RawCheckSchema>> | null | undefined,
): PullRequestChecksSummary {
  if (!rollup?.length) return 'none'
  let pending = false
  for (const check of rollup) {
    const state = checkState(check)
    if (state === 'failure' || state === 'cancelled') return 'failing'
    if (state === 'pending') pending = true
  }
  return pending ? 'pending' : 'passing'
}

export const runGit: GitRunner = (cwd, args) =>
  startGit(args, { cwd, timeoutMs: GIT_TIMEOUT_MS }).then(
    ({ stdout }) => ({ code: 0, stdout }),
    (error: unknown) => ({
      code: error instanceof GitError && typeof error.code === 'number' ? error.code : -1,
      stdout: '',
    }),
  )

/** Why a checkout cannot open a pull request, as the user should read it. */
const CREATE_REFUSALS = {
  not_git: 'This folder is not a git checkout.',
  no_branch: 'Commit something before opening a pull request.',
  detached: 'Check out a branch before opening a pull request.',
  no_remote: 'This checkout has no GitHub remote named origin.',
  gh_missing: 'Install the GitHub CLI to open pull requests.',
  signed_out: 'Sign in to the GitHub CLI to open pull requests.',
  failed: 'Git could not read this checkout.',
} satisfies Record<CheckoutPullRequestUnavailable, string>

/** What git fetched, and what gh adds about git having failed: neither is the reason. */
const CHECKOUT_NOISE = /^(?:From|remote:)\s|\s->\s|^failed to run git: exit status/
const DIVERGED = /non-fast-forward|not possible to fast-forward|diverging branches/i
const OPEN_ELSEWHERE = /refusing to fetch into .* checked out at '(.+)'/

function checkoutFailure(error: unknown, number: number): Error {
  if (!(error instanceof GhError))
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? new Error('Install the GitHub CLI to check out pull requests.')
      : error instanceof Error
        ? error
        : new Error(String(error))
  if (DIVERGED.test(error.stderr))
    return new Error(
      `The branch of pull request #${number} is already here with other commits, so it was left as it is. Rename or delete that branch, then check out again.`,
    )
  if (/gh auth login/.test(error.stderr))
    return new Error('Sign in to the GitHub CLI to check out pull requests.')
  const elsewhere = OPEN_ELSEWHERE.exec(error.stderr)?.[1]
  if (elsewhere)
    return new Error(
      `Cannot switch to pull request #${number}: already checked out at ${elsewhere}.`,
    )
  const said = error.stderr
    .split(/\r?\n/)
    .filter((line) => !CHECKOUT_NOISE.test(line))
    .join('\n')
  return new Error(formatSwitchBranchError(`pull request #${number}`, said))
}

function createFailure(error: unknown, branch: string, base: string): Error {
  const message = error instanceof Error ? error.message : String(error)
  if (/already exists/i.test(message)) {
    return new Error(`${branch} already has an open pull request into ${base}.`)
  }
  if (/no commits between/i.test(message)) {
    return new Error(`${branch} has no commits that ${base} does not have.`)
  }
  return error instanceof Error ? error : new Error(message)
}

function parseJsonOrUndefined(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

function lookupKey(origin: string, head: Head): string {
  const from = 'pull' in head ? `#${head.pull}` : `:${head.branch}`
  return `${origin.toLowerCase()}\u0000${head.repository.toLowerCase()}${from}`
}

/** GitHub answers a renamed repository under its current name; the URL carries it. */
function repositoryFromPullRequestUrl(url: string | undefined): string | undefined {
  return url ? /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)?.[1] : undefined
}

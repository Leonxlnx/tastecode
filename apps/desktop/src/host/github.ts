/**
 * GitHub, through the gh CLI signed in as you (Yolren never sees its token: gh asks GitHub
 * itself, and keeps the sign-in). The pull requests page: open ones you opened and ones
 * waiting for your review, with their size, review and checks, then the ones of yours
 * merged or closed lately; each matched to an opened folder that's a checkout of its
 * repository (by its origin's address), so a chat about it can start there. A pull
 * request's page reads the rest in one go (`pullRequestDetail`). Settings' GitHub section:
 * whether gh is installed and who it's signed in as (`githubStatus`: `gh auth status
 * --json`, never with `--show-token`), signing in on GitHub's own page (`signInGitHub`:
 * `gh auth login --web`, the one-time code passed on to type there) and switching between
 * gh's accounts (`switchGitHub`).
 */
import type { ChildProcess } from 'node:child_process'
import type {
  GitHubAccount,
  GitHubStatus,
  HostMessage,
  PullRequest,
  PullRequestCheck,
  PullRequestDetail,
} from '@yolren/contracts'
import { gitGuardEnvironment, runGit } from './git'
import { locate, runTool, startTool, stopTool } from './tools'

const fields = (value: unknown) =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const list = (value: unknown) => {
  const nodes = fields(value)['nodes']
  return Array.isArray(nodes) ? nodes : []
}
/** The last line a tool printed, for saying why something didn't work. */
const lastLine = (said: string) =>
  said
    .trim()
    .split('\n')
    .pop()
    ?.replace(/^(?:error|gh):\s*/i, '')
    .slice(0, 200) ?? ''

const AVATARS = 'https://avatars.githubusercontent.com/'
const avatarOf = (value: unknown) => {
  const url = str(value)
  return url.startsWith(AVATARS) ? url : ''
}

const QUERY = `query($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) {
    nodes {
      ... on PullRequest {
        number title url state isDraft updatedAt additions deletions
        headRefName baseRefName reviewDecision
        author { login avatarUrl(size: 48) }
        repository { nameWithOwner }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`

function prOf(raw: unknown): PullRequest | null {
  const node = fields(raw)
  const url = str(node['url'])
  const repo = str(fields(node['repository'])['nameWithOwner'])
  if (!url.startsWith('https://') || !repo) return null
  const state = str(node['state'])
  const review = str(node['reviewDecision'])
  const rollup = str(
    fields(
      fields(fields((fields(node['commits'])['nodes'] as unknown[] | undefined)?.[0])['commit'])[
        'statusCheckRollup'
      ],
    )['state'],
  )
  const avatar = avatarOf(fields(node['author'])['avatarUrl'])
  return {
    ...(avatar ? { avatar } : {}),
    url,
    number: Number(node['number']) || 0,
    title: str(node['title']).slice(0, 300),
    repo,
    author: str(fields(node['author'])['login']),
    state:
      state === 'MERGED'
        ? 'merged'
        : state === 'CLOSED'
          ? 'closed'
          : node['isDraft'] === true
            ? 'draft'
            : 'open',
    updated: Date.parse(str(node['updatedAt'])) || 0,
    branch: str(node['headRefName']),
    base: str(node['baseRefName']),
    added: Number(node['additions']) || 0,
    removed: Number(node['deletions']) || 0,
    review:
      review === 'APPROVED'
        ? 'approved'
        : review === 'CHANGES_REQUESTED'
          ? 'changes'
          : review === 'REVIEW_REQUIRED'
            ? 'required'
            : '',
    checks:
      rollup === 'SUCCESS'
        ? 'passing'
        : rollup === 'FAILURE' || rollup === 'ERROR'
          ? 'failing'
          : rollup === 'PENDING' || rollup === 'EXPECTED'
            ? 'pending'
            : '',
    mine: false,
    reviewing: false,
  }
}

/** A remote's address as owner/name ("git@github.com:a/b.git", "https://github.com/a/b"). */
function repoOf(remote: string) {
  const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remote.trim())
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null
}

async function repoOfFolder(folder: string) {
  try {
    const { stdout } = await runGit(['config', '--get', 'remote.origin.url'], {
      cwd: folder,
      timeout: 4000,
    })
    return repoOf(stdout)
  } catch {
    return null
  }
}

/** What gh says when it isn't signed in, or its sign-in no longer works. */
const SIGNED_OUT = /auth login|not logged|401|Bad credentials/i

export type PullRequests = {
  state: 'ok' | 'no-gh' | 'signed-out' | 'failed'
  prs: PullRequest[]
  login?: string
  error?: string
}

export async function listPullRequests(folders: string[]): Promise<PullRequests> {
  const gh = await locate('gh')
  if (!gh) return { state: 'no-gh', prs: [] }
  const who = await runTool(gh, ['api', 'user', '--jq', '.login'], { timeout: 15_000 })
  const login = who.stdout.trim()
  if (who.code !== 0 || !login) {
    const said = `${who.stderr}${who.stdout}`
    // Not signed in, or the sign-in no longer works; anything else is the network's.
    if (SIGNED_OUT.test(said)) return { state: 'signed-out', prs: [] }
    return { state: 'failed', prs: [], error: lastLine(said) }
  }
  const search = async (q: string, n: number) => {
    const done = await runTool(
      gh,
      ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=${q}`, '-F', `n=${n}`],
      { timeout: 25_000 },
    )
    if (done.code !== 0) throw new Error(lastLine(done.stderr) || 'gh failed')
    const nodes = list(fields(fields(JSON.parse(done.stdout))['data'])['search'])
    return nodes.flatMap((node) => prOf(node) ?? [])
  }
  try {
    const [mine, reviewing, closed, repos] = await Promise.all([
      search('is:pr is:open author:@me archived:false sort:updated-desc', 50),
      search('is:pr is:open review-requested:@me archived:false sort:updated-desc', 50),
      search('is:pr is:closed author:@me archived:false sort:updated-desc', 15),
      Promise.all(
        folders.slice(0, 40).map(async (folder) => [folder, await repoOfFolder(folder)] as const),
      ),
    ])
    const byUrl = new Map<string, PullRequest>()
    for (const pr of [...mine, ...closed]) byUrl.set(pr.url, { ...pr, mine: true })
    for (const pr of reviewing) {
      const was = byUrl.get(pr.url)
      byUrl.set(pr.url, { ...(was ?? pr), reviewing: true })
    }
    const folderOf = new Map<string, string>()
    for (const [folder, repo] of repos) if (repo && !folderOf.has(repo)) folderOf.set(repo, folder)
    const prs = [...byUrl.values()]
      .map((pr) => {
        const folder = folderOf.get(pr.repo.toLowerCase())
        return folder ? { ...pr, folder } : pr
      })
      .sort((a, b) => b.updated - a.updated)
    return { state: 'ok', prs, login }
  } catch (error) {
    return { state: 'failed', prs: [], login, error: (error as Error).message.slice(0, 200) }
  }
}

/** Checks a pull request's branch out in `cwd` (gh pr checkout). Why not, if it couldn't. */
export async function checkoutPullRequest(cwd: string, repo: string, number: number) {
  const gh = await locate('gh')
  if (!gh) return 'The GitHub CLI isn’t installed.'
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(number) || number <= 0)
    return 'That isn’t a pull request.'
  const done = await runTool(gh, ['pr', 'checkout', String(number), '--repo', repo], {
    cwd,
    timeout: 60_000,
    // gh runs git in the folder: neither its fsmonitor nor its hooks run on the checkout.
    env: gitGuardEnvironment(gh.env),
  })
  return done.code === 0
    ? null
    : lastLine(done.stderr || done.stdout) || 'gh couldn’t check it out.'
}

// ---------- A pull request's page ----------

const DETAIL = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      url body createdAt changedFiles mergeable
      commitCount: commits { totalCount }
      comments { totalCount }
      labels(first: 12) { nodes { name } }
      files(first: 100) { nodes { path additions deletions changeType } }
      latestReviews(first: 20) { nodes { state author { login avatarUrl(size: 40) } } }
      reviewRequests(first: 20) {
        nodes { requestedReviewer { __typename ... on User { login avatarUrl(size: 40) } ... on Team { name } } }
      }
      last: commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 60) { nodes {
        __typename
        ... on CheckRun { name status conclusion detailsUrl startedAt completedAt
          checkSuite { workflowRun { workflow { name } } } }
        ... on StatusContext { context state targetUrl }
      } } } } } }
    }
  }
}`

/** A description as Markdown here draws it: GitHub's HTML comments and tags taken out (their
    text stays), line breaks kept. What's left is drawn as text, never as HTML. */
function bodyOf(raw: string) {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<img\b[^>]*>/gi, '')
    .replace(
      /<\/?(?:details|summary|sub|sup|p|div|span|b|i|em|strong|kbd|picture|source|a|h[1-6]|ul|ol|li|code|pre|table|thead|tbody|tr|td|th|hr|blockquote|center|video)\b[^>]*>/gi,
      '',
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 20_000)
}

const CHECK_ORDER: Record<PullRequestCheck['state'], number> = {
  failing: 0,
  pending: 1,
  passing: 2,
  skipped: 3,
}

function checkOf(raw: unknown): PullRequestCheck | null {
  const node = fields(raw)
  const https = (value: unknown) => {
    const url = str(value)
    return url.startsWith('https://') ? { url } : {}
  }
  if (node['__typename'] === 'CheckRun') {
    const name = str(node['name'])
    if (!name) return null
    const status = str(node['status'])
    const conclusion = str(node['conclusion'])
    const state: PullRequestCheck['state'] =
      status !== 'COMPLETED'
        ? 'pending'
        : conclusion === 'SUCCESS'
          ? 'passing'
          : ['SKIPPED', 'NEUTRAL', 'CANCELLED', 'STALE'].includes(conclusion)
            ? 'skipped'
            : 'failing'
    const workflow = str(
      fields(fields(fields(node['checkSuite'])['workflowRun'])['workflow'])['name'],
    )
    const took = Date.parse(str(node['completedAt'])) - Date.parse(str(node['startedAt']))
    return {
      name,
      state,
      ...(workflow ? { workflow } : {}),
      ...https(node['detailsUrl']),
      ...(status === 'COMPLETED' && took >= 0 ? { took } : {}),
    }
  }
  if (node['__typename'] === 'StatusContext') {
    const name = str(node['context'])
    if (!name) return null
    const said = str(node['state'])
    const state: PullRequestCheck['state'] =
      said === 'SUCCESS'
        ? 'passing'
        : said === 'PENDING' || said === 'EXPECTED'
          ? 'pending'
          : 'failing'
    return { name, state, ...https(node['targetUrl']) }
  }
  return null
}

const REVIEW: Record<string, PullRequestDetail['reviews'][number]['state']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
}

const FILE_KIND: Record<string, PullRequestDetail['files'][number]['kind']> = {
  ADDED: 'added',
  DELETED: 'removed',
  RENAMED: 'renamed',
}

/** A pull request's description, checks, reviews and files. */
export async function pullRequestDetail(
  repo: string,
  number: number,
): Promise<{ detail?: PullRequestDetail; error?: string }> {
  const gh = await locate('gh')
  if (!gh) return { error: 'The GitHub CLI isn’t installed.' }
  const match = /^([\w.-]+)\/([\w.-]+)$/.exec(repo)
  if (!match || !Number.isInteger(number) || number <= 0)
    return { error: 'That isn’t a pull request.' }
  const done = await runTool(
    gh,
    [
      'api',
      'graphql',
      '-f',
      `query=${DETAIL}`,
      '-f',
      `owner=${match[1]}`,
      '-f',
      `name=${match[2]}`,
      '-F',
      `number=${number}`,
    ],
    { timeout: 25_000 },
  )
  if (done.code !== 0) return { error: lastLine(done.stderr) || 'GitHub didn’t answer.' }
  let node: Record<string, unknown>
  try {
    node = fields(fields(fields(JSON.parse(done.stdout))['data'])['repository'])[
      'pullRequest'
    ] as Record<string, unknown>
  } catch {
    return { error: 'GitHub’s answer couldn’t be read.' }
  }
  node = fields(node)
  const url = str(node['url'])
  if (!url.startsWith('https://')) return { error: 'GitHub didn’t find it.' }

  const reviews: PullRequestDetail['reviews'] = []
  for (const raw of list(node['latestReviews'])) {
    const review = fields(raw)
    const author = fields(review['author'])
    const who = str(author['login'])
    const state = REVIEW[str(review['state'])]
    if (!who || !state) continue
    const avatar = avatarOf(author['avatarUrl'])
    reviews.push({ who, state, ...(avatar ? { avatar } : {}) })
  }
  for (const raw of list(node['reviewRequests'])) {
    const asked = fields(fields(raw)['requestedReviewer'])
    const who = str(asked['login']) || str(asked['name'])
    if (!who || reviews.some((one) => one.who === who)) continue
    const avatar = avatarOf(asked['avatarUrl'])
    reviews.push({ who, state: 'requested', ...(avatar ? { avatar } : {}) })
  }

  const rollup = fields(fields(fields(list(node['last'])[0])['commit'])['statusCheckRollup'])
  const checks = list(rollup['contexts'])
    .flatMap((raw) => checkOf(raw) ?? [])
    .sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state])

  const mergeable = str(node['mergeable'])
  return {
    detail: {
      url,
      body: bodyOf(str(node['body'])),
      created: Date.parse(str(node['createdAt'])) || 0,
      commits: Number(fields(node['commitCount'])['totalCount']) || 0,
      comments: Number(fields(node['comments'])['totalCount']) || 0,
      changed: Number(node['changedFiles']) || 0,
      files: list(node['files']).flatMap((raw) => {
        const file = fields(raw)
        const path = str(file['path'])
        return path
          ? [
              {
                path,
                added: Number(file['additions']) || 0,
                removed: Number(file['deletions']) || 0,
                kind: FILE_KIND[str(file['changeType'])] ?? 'changed',
              },
            ]
          : []
      }),
      labels: list(node['labels']).flatMap((raw) => str(fields(raw)['name']) || []),
      mergeable:
        mergeable === 'MERGEABLE' ? 'yes' : mergeable === 'CONFLICTING' ? 'conflicts' : 'unknown',
      checks,
      reviews,
    },
  }
}

// ---------- Settings' GitHub ----------

/** Whether gh is installed, and who it's signed in as on github.com. */
export async function githubStatus(): Promise<GitHubStatus> {
  const gh = await locate('gh')
  if (!gh) return { state: 'no-gh', accounts: [] }
  const [said, auth] = await Promise.all([
    runTool(gh, ['--version'], { timeout: 8000 }),
    // Never with --show-token: this lists who, not their tokens.
    runTool(gh, ['auth', 'status', '--json', 'hosts', '--hostname', 'github.com'], {
      timeout: 15_000,
    }),
  ])
  const version = /gh version (\S+)/.exec(said.stdout)?.[1]
  const base = version ? { version } : {}

  let accounts: GitHubAccount[] = []
  try {
    const hosts = fields(fields(JSON.parse(auth.stdout))['hosts'])
    const listed = hosts['github.com']
    accounts = (Array.isArray(listed) ? listed : []).flatMap((raw) => {
      const one = fields(raw)
      const login = str(one['login'])
      return login
        ? [{ login, active: one['active'] === true, ok: str(one['state']) === 'success' }]
        : []
    })
  } catch {
    const why = `${auth.stderr}${auth.stdout}`
    if (/unknown flag/i.test(why)) {
      // An older gh, with no --json here: ask GitHub who this is instead.
      const who = await runTool(gh, ['api', 'user', '--jq', '.login'], { timeout: 15_000 })
      const login = who.stdout.trim()
      if (who.code === 0 && login) accounts = [{ login, active: true, ok: true }]
      else if (!SIGNED_OUT.test(`${who.stderr}${who.stdout}`))
        return { ...base, state: 'failed', accounts: [], error: lastLine(who.stderr) }
    } else if (!SIGNED_OUT.test(why) && auth.code !== 0) {
      return { ...base, state: 'failed', accounts: [], error: lastLine(why) }
    }
  }

  const active = accounts.find((one) => one.active)
  if (!active?.ok) return { ...base, state: 'signed-out', accounts }
  const user = await runTool(gh, ['api', 'user'], { timeout: 15_000 })
  let name = ''
  let avatar = ''
  try {
    const me = fields(JSON.parse(user.stdout))
    name = str(me['name'])
    avatar = avatarOf(me['avatar_url'])
  } catch {
    // Who it is is known; the name and picture are extras.
  }
  return {
    ...base,
    state: 'ok',
    accounts,
    ...(name ? { name } : {}),
    ...(avatar ? { avatar } : {}),
  }
}

type SignInStep = Omit<Extract<HostMessage, { type: 'github.signin' }>, 'type'>

/** The sign-in going on, if any: one at a time for the whole host. */
let signing: { stop: () => void } | null = null

/**
 * Signs gh in on GitHub's own page: `gh auth login --web`, which prints a one-time code to
 * type there and waits until you have. `tell` hears the code (with the page), then done or
 * failed. Gives a way to stop it (the window went, or Cancel). Starting another stops this.
 * What gh prints is only read for the code: it's never logged or passed on whole.
 */
export function signInGitHub(tell: (step: SignInStep) => void): () => void {
  signing?.stop()
  let child: ChildProcess | null = null
  let over = false
  let timer: NodeJS.Timeout | null = null
  const end = () => {
    over = true
    if (timer) clearTimeout(timer)
    if (signing === me) signing = null
  }
  const finish = (step: SignInStep) => {
    if (over) return
    end()
    tell(step)
  }
  const me = {
    stop: () => {
      if (over) return
      end()
      if (child) stopTool(child)
    },
  }
  signing = me
  tell({ step: 'starting' })
  void locate('gh').then((gh) => {
    if (over) return
    if (!gh) return finish({ step: 'failed', error: 'The GitHub CLI isn’t installed.' })
    const started = startTool(gh, ['auth', 'login', '--web', '--hostname', 'github.com'], {
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      NO_COLOR: '1',
    })
    child = started
    let said = ''
    let told = false
    const read = (chunk: Buffer) => {
      said = (said + chunk.toString('utf8')).slice(-8000)
      if (told || over) return
      const code = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i.exec(said)?.[1]
      if (!code) return
      told = true
      const page = /(https:\/\/github\.com\/login\/device\S*)/.exec(said)?.[1]
      tell({
        step: 'code',
        code: code.toUpperCase(),
        url: page ?? 'https://github.com/login/device',
      })
    }
    started.stdout.on('data', read)
    started.stderr.on('data', read)
    started.stdin.end()
    // GitHub's codes last 15 minutes; after that gh gives up by itself, and so does this.
    timer = setTimeout(() => {
      if (over) return
      stopTool(started)
      finish({ step: 'failed', error: 'The code ran out. Start again for a new one.' })
    }, 16 * 60_000)
    started.on('error', () => finish({ step: 'failed', error: 'gh couldn’t start.' }))
    started.on('close', (code) => {
      if (code === 0) finish({ step: 'done' })
      else finish({ step: 'failed', error: lastLine(said) || 'The sign-in didn’t finish.' })
    })
  })
  return me.stop
}

/** Makes another of gh's github.com accounts the one it uses. Why not, if it couldn't. */
export async function switchGitHub(login: string) {
  const gh = await locate('gh')
  if (!gh) return 'The GitHub CLI isn’t installed.'
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return 'That isn’t a GitHub account.'
  const done = await runTool(gh, ['auth', 'switch', '--hostname', 'github.com', '--user', login], {
    timeout: 15_000,
  })
  return done.code === 0 ? null : lastLine(done.stderr || done.stdout) || 'gh couldn’t switch.'
}

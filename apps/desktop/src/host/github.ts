import type { ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type {
  GitHubAccount,
  GitHubStatus,
  HostMessage,
  PullRequest,
  PullRequestCheck,
  PullRequestDetail,
} from '@yolren/contracts'
import { GitError, runGit } from '@harness/proc/git'
import { locate, runTool, startTool, stopTool, type Tool } from './tools'

const fields = (value: unknown) =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const list = (value: unknown) => {
  const nodes = fields(value)['nodes']
  return Array.isArray(nodes) ? nodes : []
}
const lastLine = (said: string) =>
  said
    .trim()
    .split('\n')
    .pop()
    ?.replace(/^(?:error|gh):\s*/i, '')
    .slice(0, 200) ?? ''

/** Why a call of gh got nothing. Cut off, or never started, it gives no reason: what it had
    printed by then (a warning, the account) is none. */
const whyNot = (done: { code: number | null; stderr: string }) =>
  (done.code === null ? '' : lastLine(done.stderr)) || 'GitHub didn’t answer.'

const AVATARS = 'https://avatars.githubusercontent.com/'
const avatarOf = (value: unknown) => {
  const url = str(value)
  return url.startsWith(AVATARS) ? url : ''
}

/** What a row of the list shows, but for its checks. */
const ROW = `number title url state isDraft updatedAt additions deletions
        headRefName headRepository { nameWithOwner } baseRefName reviewDecision
        author { login avatarUrl(size: 48) }
        repository { nameWithOwner }`

/**
 * What a query got. gh fails the whole call when GitHub kept back any part of it (an
 * organization that asks for its own sign-in, a scope the token lacks) and prints the rest all
 * the same. Null: nothing came.
 */
function dataOf(done: { code: number | null; stdout: string }) {
  if (done.code === null) return null
  try {
    const data: unknown = JSON.parse(done.stdout)
    return fields(fields(data)['data'])
  } catch {
    return null
  }
}

const QUERY = `query($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) {
    nodes {
      ... on PullRequest {
        ${ROW}
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`

/** The checks of a pull request's last commit, from its `commits(last: 1)`. */
const rollupOf = (commits: unknown) =>
  fields(fields(fields(list(commits)[0])['commit'])['statusCheckRollup'])

/** GitHub's own fold of every check, in a word. */
function checksWord(state: unknown): PullRequest['checks'] {
  if (state === 'SUCCESS') return 'passing'
  if (state === 'FAILURE' || state === 'ERROR') return 'failing'
  return state === 'PENDING' || state === 'EXPECTED' ? 'pending' : ''
}

function prOf(raw: unknown): PullRequest | null {
  const node = fields(raw)
  const url = str(node['url'])
  const repo = str(fields(node['repository'])['nameWithOwner'])
  if (!url.startsWith('https://') || !repo) return null
  const state = str(node['state'])
  const review = str(node['reviewDecision'])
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
    checks: checksWord(rollupOf(node['commits'])['state']),
    mine: false,
    reviewing: false,
  }
}

function repoOf(remote: string) {
  const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remote.trim())
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null
}

/** A folder and the GitHub repositories its remotes point at. */
type Place = { folder: string; origin: string; others: string[] }

/** What was read of each folder, and when its git settings were written last: the list is read
    every minute while checks run, and git is started again only for a folder that changed. */
const placed = new Map<string, { place: Place; written: number }>()

async function placeOf(folder: string): Promise<Place> {
  // Not there: no repository of its own, or a checkout of another one. Git says which.
  const settings = await stat(path.join(folder, '.git', 'config')).catch(() => null)
  const kept = placed.get(folder)
  if (settings && kept?.written === settings.mtimeMs) return kept.place
  const place: Place = { folder, origin: '', others: [] }
  try {
    const { stdout } = await runGit(['config', '-z', '--get-regexp', '^remote[.].*[.]url$'], {
      cwd: folder,
      timeoutMs: 4000,
    })
    for (const entry of stdout.split('\u0000')) {
      const end = entry.indexOf('\n')
      const repo = repoOf(entry.slice(end + 1))
      if (!repo) continue
      if (entry.slice(0, end) === 'remote.origin.url') place.origin = repo
      else place.others.push(repo)
    }
  } catch (error) {
    // It ends with 1 where there are no remotes. Otherwise nothing is known: asked again next time.
    if (!(error instanceof GitError && error.code === 1)) return place
  }
  if (settings) placed.set(folder, { place, written: settings.mtimeMs })
  return place
}

/** Git is started for this many folders at once, however many projects there are. */
const FOLDERS_AT_ONCE = 8

async function placesOf(folders: string[]): Promise<Place[]> {
  const places: Place[] = []
  const left = [...folders.entries()]
  const read = async () => {
    for (let next = left.shift(); next; next = left.shift())
      places[next[0]] = await placeOf(next[1])
  }
  await Promise.all(Array.from({ length: FOLDERS_AT_ONCE }, read))
  return places
}

/** What each repository is a fork of ('' when it is none), once GitHub has said. */
const parents = new Map<string, string>()

/** GitHub is asked about this many repositories in one query. */
const PARENTS_AT_ONCE = 40

async function readParents(gh: Tool, repos: string[]) {
  const asked = [...new Set(repos)].filter((repo) => repo && !parents.has(repo))
  const parts: Promise<void>[] = []
  for (let at = 0; at < asked.length; at += PARENTS_AT_ONCE)
    parts.push(readParentsOf(gh, asked.slice(at, at + PARENTS_AT_ONCE)))
  await Promise.all(parts)
}

async function readParentsOf(gh: Tool, asked: string[]) {
  const params = asked.map((_, at) => `$o${at}: String!, $n${at}: String!`).join(', ')
  const each = asked.map(
    (_, at) => `r${at}: repository(owner: $o${at}, name: $n${at}) { parent { nameWithOwner } }`,
  )
  const names = asked.flatMap((repo, at) => {
    const [owner = '', name = ''] = repo.split('/')
    return ['-f', `o${at}=${owner}`, '-f', `n${at}=${name}`]
  })
  const done = await runTool(
    gh,
    ['api', 'graphql', '-f', `query=query(${params}) { ${each.join(' ')} }`, ...names],
    { timeout: 15_000 },
  )
  const data = dataOf(done) ?? {}
  for (const [at, repo] of asked.entries())
    if (data[`r${at}`] !== undefined)
      parents.set(
        repo,
        str(fields(fields(data[`r${at}`])['parent'])['nameWithOwner']).toLowerCase(),
      )
}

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
    if (SIGNED_OUT.test(said)) return { state: 'signed-out', prs: [] }
    return { state: 'failed', prs: [], error: whyNot(who) }
  }
  /** The repository each one's branch is in: the pull request's own, or a fork. */
  const heads = new Map<string, string>()
  const search = async (q: string, n: number) => {
    const done = await runTool(
      gh,
      ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=${q}`, '-F', `n=${n}`],
      { timeout: 25_000 },
    )
    const answer = dataOf(done)?.['search']
    if (!answer) throw new Error(whyNot(done))
    return list(answer).flatMap((node) => {
      const pr = prOf(node)
      if (!pr) return []
      const from = str(fields(fields(node)['headRepository'])['nameWithOwner']).toLowerCase()
      if (from) heads.set(pr.url, from)
      return pr
    })
  }
  try {
    const [mine, reviewing, reviewed, closed, places] = await Promise.all([
      search('is:pr is:open author:@me archived:false sort:updated-desc', 50),
      search('is:pr is:open review-requested:@me archived:false sort:updated-desc', 50),
      // GitHub takes a request away with the review: without these, one just approved would be
      // nowhere. The rest is worth showing without them.
      search(
        'is:pr is:open reviewed-by:@me -author:@me archived:false sort:updated-desc',
        30,
      ).catch((): PullRequest[] => []),
      search('is:pr is:closed author:@me archived:false sort:updated-desc', 15),
      placesOf(folders),
    ])
    const byUrl = new Map<string, PullRequest>()
    for (const pr of [...mine, ...closed]) byUrl.set(pr.url, { ...pr, mine: true })
    for (const pr of reviewing) {
      const was = byUrl.get(pr.url)
      byUrl.set(pr.url, { ...(was ?? pr), reviewing: true })
    }
    for (const pr of reviewed) if (!byUrl.has(pr.url)) byUrl.set(pr.url, pr)
    // Where one is opened here, the closest first: a folder of its repository, one with that as
    // another remote, the fork it comes from, or any fork of its repository.
    const placeFor = (pr: PullRequest) => {
      const repo = pr.repo.toLowerCase()
      const from = heads.get(pr.url)
      return (
        places.find((place) => place.origin === repo) ??
        places.find((place) => place.others.includes(repo)) ??
        places.find((place) => from !== undefined && place.origin === from) ??
        places.find((place) => place.origin !== '' && parents.get(place.origin) === repo)
      )
    }
    if ([...byUrl.values()].some((pr) => !placeFor(pr)))
      await readParents(
        gh,
        places.map((place) => place.origin),
      )
    const prs = [...byUrl.values()]
      .map((pr) => {
        const folder = placeFor(pr)?.folder
        return folder ? { ...pr, folder } : pr
      })
      .sort((a, b) => b.updated - a.updated)
    return { state: 'ok', prs, login }
  } catch (error) {
    return { state: 'failed', prs: [], login, error: (error as Error).message.slice(0, 200) }
  }
}

const DETAIL = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ${ROW}
      body createdAt changedFiles mergeable
      commitCount: commits { totalCount }
      comments { totalCount }
      labels(first: 12) { nodes { name } }
      files(first: 100) { nodes { path additions deletions changeType } }
      latestOpinionatedReviews(first: 20) { nodes { state author { login avatarUrl(size: 40) } } }
      latestReviews(first: 20) { nodes { state author { login avatarUrl(size: 40) } } }
      reviewRequests(first: 20) {
        nodes { requestedReviewer { __typename ... on User { login avatarUrl(size: 40) } ... on Team { name } } }
      }
      last: commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { totalCount nodes {
        __typename
        ... on CheckRun { name status conclusion detailsUrl startedAt completedAt
          checkSuite { workflowRun { workflow { name } } } }
        ... on StatusContext { context state targetUrl }
      } } } } } }
    }
  }
}`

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
    // A cancelled job (a timeout, or stopped by hand) fails the pull request's checks on
    // GitHub, and the server's summary says so (foldChecks): listed as skipped here, the
    // Changes foot read "Checks failing" with no job to name and no Fix CI.
    const state: PullRequestCheck['state'] =
      status !== 'COMPLETED'
        ? 'pending'
        : conclusion === 'SUCCESS'
          ? 'passing'
          : ['SKIPPED', 'NEUTRAL', 'STALE'].includes(conclusion)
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

export async function pullRequestDetail(
  repo: string,
  number: number,
): Promise<{ detail?: PullRequestDetail; row?: PullRequest; error?: string }> {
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
  const data = dataOf(done) ?? {}
  const node = fields(fields(data['repository'])['pullRequest'])
  const url = str(node['url'])
  if (!url.startsWith('https://'))
    return {
      error: done.code === 0 ? 'GitHub didn’t find it.' : whyNot(done),
    }

  const byReviewer = new Map<string, PullRequestDetail['reviews'][number]>()
  const addReviews = (rawList: unknown) => {
    for (const raw of list(rawList)) {
      const review = fields(raw)
      const author = fields(review['author'])
      const who = str(author['login'])
      const state = REVIEW[str(review['state'])]
      if (!who || !state) continue
      const key = who.toLowerCase()
      if (byReviewer.has(key)) continue
      const avatar = avatarOf(author['avatarUrl'])
      byReviewer.set(key, { who, state, ...(avatar ? { avatar } : {}) })
    }
  }
  // A reply to a review thread is a COMMENTED review in latestReviews and must not replace a
  // reviewer's approval or change request from latestOpinionatedReviews.
  addReviews(node['latestOpinionatedReviews'])
  addReviews(node['latestReviews'])
  for (const raw of list(node['reviewRequests'])) {
    const asked = fields(fields(raw)['requestedReviewer'])
    const who = str(asked['login']) || str(asked['name'])
    if (!who) continue
    const key = who.toLowerCase()
    if (byReviewer.has(key)) continue
    const avatar = avatarOf(asked['avatarUrl'])
    byReviewer.set(key, { who, state: 'requested', ...(avatar ? { avatar } : {}) })
  }
  const reviews = [...byReviewer.values()]

  const rollup = rollupOf(node['last'])
  const contexts = list(rollup['contexts'])
  const checks = contexts
    .flatMap((raw) => checkOf(raw) ?? [])
    .sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state])

  const viewer = str(fields(data['viewer'])['login'])
  const row = prOf({ ...node, commits: node['last'] })
  const mergeable = str(node['mergeable'])
  return {
    ...(row
      ? {
          row: {
            ...row,
            mine: viewer !== '' && row.author === viewer,
            reviewing: reviews.some((one) => one.who === viewer && one.state === 'requested'),
          },
        }
      : {}),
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
      checksTotal: Math.max(
        checks.length,
        (Number(fields(rollup['contexts'])['totalCount']) || 0) - (contexts.length - checks.length),
      ),
      rollup: checksWord(rollup['state']),
      reviews,
    },
  }
}

export async function githubStatus(): Promise<GitHubStatus> {
  const gh = await locate('gh')
  if (!gh) return { state: 'no-gh', accounts: [] }
  const [said, auth] = await Promise.all([
    runTool(gh, ['--version'], { timeout: 8000 }),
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
      const who = await runTool(gh, ['api', 'user', '--jq', '.login'], { timeout: 15_000 })
      const login = who.stdout.trim()
      if (who.code === 0 && login) accounts = [{ login, active: true, ok: true }]
      else if (!SIGNED_OUT.test(`${who.stderr}${who.stdout}`))
        return { ...base, state: 'failed', accounts: [], error: whyNot(who) }
    } else if (!SIGNED_OUT.test(why) && auth.code !== 0) {
      return {
        ...base,
        state: 'failed',
        accounts: [],
        error: whyNot({ code: auth.code, stderr: why }),
      }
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
  } catch {}
  return {
    ...base,
    state: 'ok',
    accounts,
    ...(name ? { name } : {}),
    ...(avatar ? { avatar } : {}),
  }
}

type SignInStep = Omit<Extract<HostMessage, { type: 'github.signin' }>, 'type'>

let signing: { stop: () => void } | null = null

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

export async function switchGitHub(login: string) {
  const gh = await locate('gh')
  if (!gh) return 'The GitHub CLI isn’t installed.'
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return 'That isn’t a GitHub account.'
  const done = await runTool(gh, ['auth', 'switch', '--hostname', 'github.com', '--user', login], {
    timeout: 15_000,
  })
  return done.code === 0 ? null : lastLine(done.stderr || done.stdout) || 'gh couldn’t switch.'
}

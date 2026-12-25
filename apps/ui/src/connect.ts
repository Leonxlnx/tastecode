import { useSyncExternalStore } from 'react'
import type { GitHubStatus, HostMessage, PullRequest, PullRequestDetail } from '@yolren/contracts'
import { answered, STATUS_WORDS } from './features/commit/status'
import { host, request } from './host'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

function next<K extends HostMessage['type']>(
  type: K,
  match: (message: Extract<HostMessage, { type: K }>) => boolean,
  send: () => void,
): Promise<Extract<HostMessage, { type: K }>> {
  return new Promise((resolve) => {
    const stop = host.on((message) => {
      if (message.type !== type) return
      const answer = message as Extract<HostMessage, { type: K }>
      if (!match(answer)) return
      stop()
      resolve(answer)
    })
    send()
  })
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export type Done = { ok: boolean; error?: string }

export type PullRequests = Omit<Extract<HostMessage, { type: 'prs.list' }>, 'type' | 'id'>

const ago = (minutes: number) => Date.now() - minutes * 60_000

const EXAMPLE_PRS: PullRequest[] = [
  {
    url: 'https://github.com/example/yolren/pull/128',
    number: 128,
    title: 'Side chat runs on a real agent',
    repo: 'example/yolren',
    author: 'you',
    state: 'open',
    updated: ago(12),
    branch: 'side-chat-agent',
    base: 'main',
    added: 412,
    removed: 96,
    review: 'required',
    checks: 'pending',
    mine: true,
    reviewing: false,
    folder: 'yolren',
  },
  {
    url: 'https://github.com/example/yolren/pull/127',
    number: 127,
    title: 'Pull requests page',
    repo: 'example/yolren',
    author: 'you',
    state: 'draft',
    updated: ago(95),
    branch: 'prs-page',
    base: 'main',
    added: 980,
    removed: 12,
    review: '',
    checks: 'failing',
    mine: true,
    reviewing: false,
    folder: 'yolren',
  },
  {
    url: 'https://github.com/example/web/pull/311',
    number: 311,
    title: 'Speed up the marketing site’s first paint',
    repo: 'example/web',
    author: 'mara',
    state: 'open',
    updated: ago(60 * 5),
    branch: 'perf/first-paint',
    base: 'main',
    added: 88,
    removed: 140,
    review: 'required',
    checks: 'passing',
    mine: false,
    reviewing: true,
  },
  {
    url: 'https://github.com/example/api/pull/54',
    number: 54,
    title: 'Rate limits per workspace',
    repo: 'example/api',
    author: 'jules',
    state: 'open',
    updated: ago(60 * 26),
    branch: 'rate-limits',
    base: 'main',
    added: 230,
    removed: 31,
    review: 'changes',
    checks: 'passing',
    mine: false,
    reviewing: true,
  },
  {
    url: 'https://github.com/example/yolren/pull/121',
    number: 121,
    title: 'Chat list: organize by activity',
    repo: 'example/yolren',
    author: 'you',
    state: 'merged',
    updated: ago(60 * 50),
    branch: 'chat-activity',
    base: 'main',
    added: 340,
    removed: 120,
    review: 'approved',
    checks: 'passing',
    mine: true,
    reviewing: false,
    folder: 'yolren',
  },
  {
    url: 'https://github.com/example/yolren/pull/118',
    number: 118,
    title: 'Try Liquid Glass behind the window',
    repo: 'example/yolren',
    author: 'you',
    state: 'closed',
    updated: ago(60 * 24 * 6),
    branch: 'liquid-glass',
    base: 'main',
    added: 510,
    removed: 4,
    review: '',
    checks: '',
    mine: true,
    reviewing: false,
    folder: 'yolren',
  },
]

const exampleDetail = (pr: PullRequest): PullRequestDetail => ({
  url: pr.url,
  rollup: pr.checks,
  checksTotal: pr.checks === '' ? 0 : 5,
  body:
    pr.number === 311
      ? 'The landing page waited on three web fonts and a hero video before it drew anything.\n\n- Fonts load with `font-display: swap`, the two weights we use only\n- The hero video starts after first paint\n- Images below the fold are lazy\n\nFirst paint on a mid phone goes from **2.4s to 1.1s**.'
      : pr.number === 54
        ? 'Each workspace gets its own bucket instead of one per API key, so one busy integration can’t starve the rest.\n\n1. A bucket per workspace, sized by plan\n2. `429` answers carry `Retry-After`\n3. Limits show on the usage page'
        : '',
  created: pr.updated - 3 * 86_400_000,
  commits: 3 + (pr.number % 5),
  comments: pr.number % 4,
  changed: 6,
  files: [
    {
      path: 'apps/web/src/PullRequests.tsx',
      added: Math.round(pr.added * 0.6),
      removed: Math.round(pr.removed * 0.5),
      kind: 'changed',
    },
    {
      path: 'apps/web/src/styles/desktop.css',
      added: Math.round(pr.added * 0.3),
      removed: Math.round(pr.removed * 0.3),
      kind: 'changed',
    },
    { path: 'apps/web/src/connect.ts', added: 24, removed: 4, kind: 'changed' },
    { path: 'apps/desktop/src/host/github.ts', added: 61, removed: 0, kind: 'added' },
    { path: 'packages/contracts/src/index.ts', added: 18, removed: 2, kind: 'changed' },
    { path: 'apps/web/src/old/PrList.tsx', added: 0, removed: 40, kind: 'removed' },
  ],
  labels: pr.number === 54 ? ['api', 'billing'] : [],
  mergeable: pr.number === 127 ? 'conflicts' : 'yes',
  checks:
    pr.checks === ''
      ? []
      : [
          {
            name: 'typecheck',
            workflow: 'CI',
            state:
              pr.checks === 'failing' ? 'failing' : pr.checks === 'pending' ? 'pending' : 'passing',
            took: 74_000,
          },
          { name: 'lint', workflow: 'CI', state: 'passing', took: 41_000 },
          {
            name: 'build (macos-latest)',
            workflow: 'Build',
            state: pr.checks === 'pending' ? 'pending' : 'passing',
            took: 312_000,
          },
          { name: 'build (windows-latest)', workflow: 'Build', state: 'passing', took: 405_000 },
          { name: 'deploy preview', workflow: 'Preview', state: 'skipped' },
        ],
  reviews:
    pr.review === 'approved'
      ? [{ who: 'mara', state: 'approved' }]
      : pr.review === 'changes'
        ? [
            { who: 'you', state: 'changes' },
            { who: 'sam', state: 'commented' },
          ]
        : pr.review === 'required'
          ? [{ who: pr.mine ? 'jules' : 'you', state: 'requested' }]
          : [],
})

/** What was read last, to draw a page at once while it is read again. */
const details = new Map<string, { updated: number; detail: PullRequestDetail; at: number }>()
/** The read that opened a page is as good as that page's own. */
const JUST_MS = 2_000

export type ReadPullRequest = { detail?: PullRequestDetail; row?: PullRequest; error?: string }

/** Always asks GitHub: a check that ends, or a conflict found, moves nothing in the list that
    could tell an old answer from a new one. */
export async function pullRequestDetail(
  pr: Pick<PullRequest, 'url' | 'repo' | 'number'>,
): Promise<ReadPullRequest> {
  const keep = (row: PullRequest, detail: PullRequestDetail) =>
    details.set(row.url, { updated: row.updated, detail, at: Date.now() })
  if (!host.available) {
    await wait(450)
    const row = EXAMPLE_PRS.find((one) => one.url === pr.url)
    if (!row) return { error: 'GitHub didn’t find it.' }
    const detail = exampleDetail(row)
    keep(row, detail)
    return { detail, row }
  }
  const { detail, row, error } = await answered(
    request((id) => ({ type: 'prs.detail', id, repo: pr.repo, number: pr.number }), 'prs.detail'),
    { type: 'prs.detail' as const, id: '' },
  )
  if (!detail) return { error: error ?? STATUS_WORDS.noAnswer }
  if (row) keep(row, detail)
  return { detail, ...(row ? { row } : {}) }
}

export const keptDetail = (pr: PullRequest) => {
  const kept = details.get(pr.url)
  return kept && kept.updated === pr.updated ? kept.detail : null
}

export const justRead = (pr: PullRequest) => {
  const kept = details.get(pr.url)
  return kept !== undefined && Date.now() - kept.at < JUST_MS
}

export async function listPullRequests(folders: string[]): Promise<PullRequests> {
  if (!host.available) {
    await wait(700)
    return { state: 'ok', prs: host.demo ? EXAMPLE_PRS : [], login: 'you' }
  }
  const {
    type: _type,
    id: _id,
    ...answer
  } = await answered(
    request((id) => ({ type: 'prs.list', id, folders }), 'prs.list'),
    {
      type: 'prs.list' as const,
      id: '',
      state: 'failed' as const,
      prs: [],
      error: STATUS_WORDS.noAnswer,
    },
  )
  return answer
}

let exampleSignedIn = true

export async function githubStatus(): Promise<GitHubStatus> {
  if (!host.available) {
    await wait(350)
    return exampleSignedIn
      ? {
          state: 'ok',
          version: '2.101.0',
          accounts: [
            { login: 'you', active: true, ok: true },
            { login: 'you-at-work', active: false, ok: true },
          ],
          name: 'You',
        }
      : { state: 'signed-out', version: '2.101.0', accounts: [] }
  }
  const { type: _type, ...status } = await next(
    'github.status',
    () => true,
    () => host.send({ type: 'github.status' }),
  )
  return status
}

export type SignInStep = Omit<Extract<HostMessage, { type: 'github.signin' }>, 'type'>

export function signInGitHub(onStep: (step: SignInStep) => void): () => void {
  if (!host.available) {
    const timers = [
      setTimeout(() => onStep({ step: 'starting' }), 0),
      setTimeout(
        () => onStep({ step: 'code', code: 'B7C2-9QXM', url: 'https://github.com/login/device' }),
        700,
      ),
      setTimeout(() => {
        exampleSignedIn = true
        changed()
        onStep({ step: 'done' })
      }, 6000),
    ]
    return () => timers.forEach(clearTimeout)
  }
  let over = false
  const stop = host.on((message) => {
    if (message.type !== 'github.signin') return
    const { type: _type, ...step } = message
    if (step.step === 'done' || step.step === 'failed') {
      over = true
      stop()
      if (step.step === 'done') changed()
    }
    onStep(step)
  })
  host.send({ type: 'github.signin' })
  return () => {
    if (over) return
    over = true
    stop()
    host.send({ type: 'github.cancel' })
  }
}

// TasteCode's: the sign-in under way, kept outside the page that started it. Held by the
// button, leaving Settings (or its GitHub section, or its tab) mid sign-in sent
// `github.cancel`, so finishing on github.com signed nothing in and the page offered a plain
// Sign in again. It goes on until it is done, fails, or Cancel is pressed; the button shows it
// again when it comes back.
let signing: { step: SignInStep | null; stop: () => void } | null = null
const signingListeners = new Set<() => void>()
const tellSigning = () => signingListeners.forEach((listener) => listener())

export function useGitHubSignIn(): SignInStep | null {
  return useSyncExternalStore(
    (listener) => {
      signingListeners.add(listener)
      return () => void signingListeners.delete(listener)
    },
    () => signing?.step ?? null,
  )
}

export function startGitHubSignIn() {
  signing?.stop()
  const one: NonNullable<typeof signing> = { step: null, stop: () => {} }
  signing = one
  one.stop = signInGitHub((step) => {
    if (signing !== one) return
    one.step = step
    tellSigning()
  })
  tellSigning()
}

export function cancelGitHubSignIn() {
  signing?.stop()
  signing = null
  tellSigning()
}

/** A finished sign-in (done, or failed with its reason) is let go once no one shows it. */
export function forgetFinishedGitHubSignIn() {
  if (signing?.step?.step === 'done' || signing?.step?.step === 'failed') {
    signing = null
    tellSigning()
  }
}

export async function switchGitHub(login: string): Promise<Done> {
  if (!host.available) {
    await wait(400)
    changed()
    return { ok: true }
  }
  const { ok, error } = await request((id) => ({ type: 'github.switch', id, login }), 'github.done')
  if (ok) changed()
  return error ? { ok, error } : { ok }
}

type GitHubPrefs = { drafts: boolean; onlyOpened: boolean }

const PREFS_KEY = 'yolren.github'
const DEFAULT_PREFS: GitHubPrefs = { drafts: true, onlyOpened: false }

function readPrefs(): GitHubPrefs {
  try {
    const saved = JSON.parse(
      localStorage.getItem(PREFS_KEY) ?? 'null',
    ) as Partial<GitHubPrefs> | null
    return {
      drafts: typeof saved?.drafts === 'boolean' ? saved.drafts : DEFAULT_PREFS.drafts,
      onlyOpened:
        typeof saved?.onlyOpened === 'boolean' ? saved.onlyOpened : DEFAULT_PREFS.onlyOpened,
    }
  } catch {
    return DEFAULT_PREFS
  }
}

let prefs = readPrefs()
let account = 0
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((listener) => listener())
function changed() {
  account += 1
  tell()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setGitHubPrefs(patch: Partial<GitHubPrefs>) {
  prefs = { ...prefs, ...patch }
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  tell()
}

export function useGitHubPrefs() {
  return useSyncExternalStore(subscribe, () => prefs)
}

export function useGitHubAccount() {
  return useSyncExternalStore(subscribe, () => account)
}

export async function projectsHome(): Promise<string> {
  if (!host.available) return '~/code'
  const { path } = await next(
    'project.where',
    () => true,
    () => host.send({ type: 'project.where' }),
  )
  return path
}

/** A project made (`path`, with `note` when there's something to know about it) or why not.
    `noPlace`: the folder it was to go in isn't there. */
export type Made = { path?: string; error?: string; note?: string; noPlace?: boolean }

/** Tells the host to call off the project asked for as `id` once `signal` aborts. */
const cancelWith = (id: string, signal: AbortSignal | undefined) =>
  signal?.addEventListener('abort', () => host.send({ type: 'project.cancel', id }), { once: true })

/** Makes a new folder. Aborted, the folder goes again. */
export async function createProject(
  parent: string,
  name: string,
  git: boolean,
  signal?: AbortSignal,
): Promise<Made> {
  if (!host.available) {
    await wait(500)
    return { error: 'Projects are made in the desktop app.' }
  }
  const { path, error, note, noPlace } = await request((id) => {
    cancelWith(id, signal)
    return { type: 'project.create', id, parent, name, git }
  }, 'project.made')
  if (error) return noPlace ? { error, noPlace } : { error }
  if (!path) return { error: 'It couldn’t be made.' }
  return note ? { path, note } : { path }
}

/** Clones a repository. Aborted, git stops and its half-made folder goes. */
export async function cloneProject(
  parent: string,
  url: string,
  name?: string,
  signal?: AbortSignal,
): Promise<Made> {
  if (!host.available) {
    await wait(900)
    return { error: 'Repositories are cloned in the desktop app.' }
  }
  const { path, error, noPlace } = await request((id) => {
    cancelWith(id, signal)
    return name
      ? { type: 'project.clone', id, parent, url, name }
      : { type: 'project.clone', id, parent, url }
  }, 'project.made')
  if (error) return noPlace ? { error, noPlace } : { error }
  return path ? { path } : { error: 'The clone didn’t work.' }
}

/**
 * The window's side of the host's connections, skills, pull requests and new projects
 * (the host's connect.ts, github.ts and projects.ts): a call each, answered when the host
 * answers. Claude Code's MCP servers and skills are its own (Yolren asks it, or reads its
 * skills' folders); pull requests come from the GitHub CLI signed in as you. In a plain
 * browser there's no host: examples stand in, so the pages can be looked at.
 */
import { useSyncExternalStore } from 'react'
import type {
  GitHubStatus,
  HostMessage,
  McpScope,
  McpServer,
  PullRequest,
  PullRequestDetail,
  Skill,
} from '@yolren/contracts'
import { host, request } from './host'

// Holds the window's state (and its line to the host): swapped in place by the dev
// server's hot update it would start over empty, so the chats and what's open in them
// vanished until a reload. A change here reloads the page instead (the host keeps it all).
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** Waits for the first message of a type that `match` accepts (answers that carry no id). */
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

// ---------- MCP servers ----------

let exampleServers: McpServer[] = [
  {
    name: 'github',
    scope: 'user',
    status: 'connected',
    transport: 'http',
    detail: 'api.githubcopilot.com',
    tools: 41,
  },
  {
    name: 'linear',
    scope: 'user',
    status: 'needs-auth',
    transport: 'http',
    detail: 'mcp.linear.app',
  },
  {
    name: 'playwright',
    scope: 'project',
    status: 'connected',
    transport: 'stdio',
    detail: 'npx',
    tools: 21,
  },
  {
    name: 'postgres',
    scope: 'local',
    status: 'failed',
    transport: 'stdio',
    detail: 'uvx',
    error: 'Connection closed: the server exited as it started.',
  },
]
// Only the designer's demo (no server either) starts with examples; with the engine, none.
if (!host.demo) exampleServers = []

export type Servers = { servers: McpServer[]; error?: string }

/** The MCP servers Claude Code sees in a folder (empty: your home), each with its state. */
export async function listServers(cwd: string): Promise<Servers> {
  if (!host.available) {
    await wait(500)
    return { servers: exampleServers }
  }
  const { servers, error } = await next(
    'mcp.list',
    (message) => message.cwd === cwd,
    () => host.send({ type: 'mcp.list', cwd }),
  )
  return error ? { servers, error } : { servers }
}

export type Done = { ok: boolean; error?: string }

export async function addServer(
  cwd: string,
  name: string,
  scope: McpScope,
  transport: 'stdio' | 'http',
  target: string,
): Promise<Done> {
  if (!host.available) {
    await wait(700)
    exampleServers = [
      ...exampleServers.filter((one) => one.name !== name),
      {
        name,
        scope,
        status: 'connected',
        transport,
        detail: transport === 'http' ? new URL(target).host : target.split(/\s+/)[0]!,
        tools: 6,
      },
    ]
    return { ok: true }
  }
  const { ok, error } = await request(
    (id) => ({ type: 'mcp.add', id, cwd, name, scope, transport, target }),
    'mcp.done',
  )
  return error ? { ok, error } : { ok }
}

export async function removeServer(cwd: string, name: string, scope: McpScope): Promise<Done> {
  if (!host.available) {
    await wait(500)
    exampleServers = exampleServers.filter((one) => one.name !== name)
    return { ok: true }
  }
  const { ok, error } = await request(
    (id) => ({ type: 'mcp.remove', id, cwd, name, scope }),
    'mcp.done',
  )
  return error ? { ok, error } : { ok }
}

// ---------- Skills ----------

let exampleSkills: Skill[] = [
  {
    name: 'release-notes',
    description: 'Writes release notes from the commits since the last tag.',
    path: '~/code/yolren/.claude/skills/release-notes',
    where: 'project',
    kind: 'skill',
  },
  {
    name: 'review',
    description: 'Reviews the uncommitted changes for bugs before a commit.',
    path: '~/.claude/commands/review.md',
    where: 'user',
    kind: 'command',
  },
  {
    name: 'pdf',
    description: 'Reads, fills and makes PDF files.',
    path: '~/.claude/skills/pdf',
    where: 'user',
    kind: 'skill',
  },
]
if (!host.demo) exampleSkills = []

/** Claude Code's skills and commands: the folder's first, then yours. */
export async function listSkills(cwd: string): Promise<Skill[]> {
  if (!host.available) {
    await wait(300)
    return exampleSkills
  }
  const { skills } = await next(
    'skills.list',
    (message) => message.cwd === cwd,
    () => host.send({ type: 'skills.list', cwd }),
  )
  return skills
}

/** A new skill: a folder with a SKILL.md to fill in. Its folder, or why it couldn't. */
export async function createSkill(
  cwd: string,
  where: 'user' | 'project',
  name: string,
  description: string,
): Promise<{ path?: string; error?: string }> {
  if (!host.available) {
    await wait(400)
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/[^\w-]+/g, '-')
    const path =
      where === 'user' ? `~/.claude/skills/${slug}` : `~/code/yolren/.claude/skills/${slug}`
    exampleSkills = [{ name: slug, description, path, where, kind: 'skill' }, ...exampleSkills]
    return { path }
  }
  const { path, error } = await request(
    (id) => ({ type: 'skills.create', id, cwd, where, name, description }),
    'skills.created',
  )
  return error ? { error } : path ? { path } : { error: 'It couldn’t be made.' }
}

/** Takes a skill or command away (to the Trash, so it can come back). */
export async function trashSkill(skill: Skill) {
  if (!host.available) {
    await wait(300)
    exampleSkills = exampleSkills.filter((one) => one.path !== skill.path)
    return true
  }
  return (await window.yolren?.trash(skill.path)) ?? false
}

// ---------- Pull requests ----------

export type PullRequests = Omit<Extract<HostMessage, { type: 'prs.list' }>, 'type'>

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

// A pull request's page, kept per pull request until it moves on GitHub.
const details = new Map<string, { updated: number; detail: PullRequestDetail }>()

/** What a pull request's page shows beyond its row (kept until it moves on GitHub). */
export async function pullRequestDetail(
  pr: PullRequest,
): Promise<{ detail?: PullRequestDetail; error?: string }> {
  const kept = details.get(pr.url)
  if (kept && kept.updated === pr.updated) return { detail: kept.detail }
  if (!host.available) {
    await wait(450)
    const detail = exampleDetail(pr)
    details.set(pr.url, { updated: pr.updated, detail })
    return { detail }
  }
  const { detail, error } = await request(
    (id) => ({ type: 'prs.detail', id, repo: pr.repo, number: pr.number }),
    'prs.detail',
  )
  if (detail) details.set(pr.url, { updated: pr.updated, detail })
  return detail ? { detail } : { error: error ?? 'GitHub didn’t answer.' }
}

/** The page's detail if it's already been read, to draw at once. */
export const keptDetail = (pr: PullRequest) => {
  const kept = details.get(pr.url)
  return kept && kept.updated === pr.updated ? kept.detail : null
}

/** Your pull requests and the ones waiting for your review (`folders`: to match them to). */
export async function listPullRequests(folders: string[]): Promise<PullRequests> {
  if (!host.available) {
    await wait(700)
    return { state: 'ok', prs: host.demo ? EXAMPLE_PRS : [], login: 'you' }
  }
  const { type: _type, ...answer } = await next(
    'prs.list',
    () => true,
    () => host.send({ type: 'prs.list', folders }),
  )
  return answer
}

export async function checkoutPullRequest(
  cwd: string,
  repo: string,
  number: number,
): Promise<Done> {
  if (!host.available) {
    await wait(600)
    return { ok: true }
  }
  const { ok, error } = await request(
    (id) => ({ type: 'prs.checkout', id, cwd, repo, number }),
    'prs.done',
  )
  return error ? { ok, error } : { ok }
}

// ---------- GitHub ----------

let exampleSignedIn = true

/** Whether the GitHub CLI is installed and who it's signed in as. */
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

/** Signs gh in on GitHub's own page; `onStep` hears the one-time code, then done or failed.
    Gives a way to cancel it. */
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

/** Makes another of gh's accounts the one it uses. */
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

/** What the pull requests page shows (Settings' GitHub section): kept in localStorage. */
export type GitHubPrefs = { drafts: boolean; onlyOpened: boolean }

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
/** Counts the times who's signed in changed (a sign-in, a switch), so pages read again. */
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

/** Changes whenever who gh is signed in as changes. */
export function useGitHubAccount() {
  return useSyncExternalStore(subscribe, () => account)
}

// ---------- New project ----------

/** Where new projects go unless another place is picked. */
export async function projectsHome(): Promise<string> {
  if (!host.available) return '~/code'
  const { path } = await next(
    'project.where',
    () => true,
    () => host.send({ type: 'project.where' }),
  )
  return path
}

export type Made = { path?: string; error?: string }

export async function createProject(parent: string, name: string, git: boolean): Promise<Made> {
  if (!host.available) {
    await wait(500)
    return { error: 'Projects are made in the desktop app.' }
  }
  const { path, error } = await request(
    (id) => ({ type: 'project.create', id, parent, name, git }),
    'project.made',
  )
  return error ? { error } : path ? { path } : { error: 'It couldn’t be made.' }
}

export async function cloneProject(parent: string, url: string, name?: string): Promise<Made> {
  if (!host.available) {
    await wait(900)
    return { error: 'Repositories are cloned in the desktop app.' }
  }
  const { path, error } = await request(
    (id) =>
      name
        ? { type: 'project.clone', id, parent, url, name }
        : { type: 'project.clone', id, parent, url },
    'project.made',
  )
  return error ? { error } : path ? { path } : { error: 'The clone didn’t work.' }
}

/**
 * A small GitHub for the Pull requests page's tests: it keeps its pull requests, takes what is
 * done to them and answers as the two sides the page talks to do, the desktop host (`prs.*`)
 * and TasteCode's server behind the engine's own `pr.*` (engine/prs/service.ts, the real one).
 */
import type {
  ClientMessage,
  HostMessage,
  PullRequest,
  PullRequestCheck,
  PullRequestDetail,
} from '@yolren/contracts'
import type { Connection } from '../engine/core/types'
import type { PullRequestAction } from '../engine/core/dev-prs'
import { createPrService } from '../engine/prs/service'

export type FakePr = {
  repo: string
  number: number
  title: string
  author: string
  state: 'open' | 'merged' | 'closed'
  draft: boolean
  /** When GitHub says it changed. A check that ends, or a conflict found, doesn't move it. */
  updated: number
  head: string
  /** Commits it was at before, and still has. */
  past: string[]
  branch: string
  base: string
  checks: PullRequestCheck[]
  mergeable: PullRequestDetail['mergeable']
  /** `mergeStateStatus`. */
  merge: 'CLEAN' | 'BLOCKED' | 'BEHIND' | 'UNSTABLE' | 'DIRTY' | 'UNKNOWN'
  autoMerge?: 'merge' | 'squash' | 'rebase'
  mergedBy?: 'merge' | 'squash' | 'rebase'
  canPush: boolean
  body: string
  comments: string[]
  /** `commit`: the one the review is about. */
  reviews: {
    who: string
    state: 'approved' | 'changes' | 'commented' | 'dismissed'
    commit?: string
  }[]
  requested: string[]
  assignees: string[]
  labels: string[]
  milestone?: string
  /** GitHub's search has it: it lags behind a new one. */
  indexed: boolean
}

export const github = {
  login: 'you',
  /** GitHub can't be reached: every read and write fails. */
  down: false,
  /** Only TasteCode's server can't reach it: the page is read, what can be done to it is not. */
  refusing: false,
  prs: [] as FakePr[],
  /** The project folders here and the branch each is on; the first is where the app is. */
  folders: new Map<string, string>(),
  /** Chats work in them. */
  working: false,
  /** Everything the page sent. */
  sent: [] as ClientMessage[],
  /** Messages of this type wait for `let()`. */
  hold: null as ClientMessage['type'] | null,
  held: [] as (() => void)[],
}

export function reset() {
  github.login = 'you'
  github.down = false
  github.refusing = false
  github.prs = []
  github.folders.clear()
  github.working = false
  github.sent = []
  github.hold = null
  github.held = []
}

/** Answers what was held back, the oldest first. */
export const letGo = () => {
  github.hold = null
  for (const answer of github.held.splice(0)) answer()
}

export const count = (type: ClientMessage['type']) =>
  github.sent.filter((one) => one.type === type).length

const REPO = 'owner/app'
let heads = 0
export const newHead = () => (++heads).toString(16).padStart(40, 'a')

export function fakePr(over: Partial<FakePr> & { number: number }): FakePr {
  const pr: FakePr = {
    repo: REPO,
    title: `Change ${over.number}`,
    author: 'you',
    state: 'open',
    draft: false,
    updated: Date.now() - 60_000 * over.number,
    head: newHead(),
    past: [],
    branch: `change-${over.number}`,
    base: 'main',
    checks: [],
    mergeable: 'yes',
    merge: 'CLEAN',
    canPush: true,
    body: '',
    comments: [],
    reviews: [],
    requested: [],
    assignees: [],
    labels: [],
    indexed: true,
    ...over,
  }
  github.prs.push(pr)
  return pr
}

/** Someone pushes to it. */
export function pushTo(pr: FakePr) {
  pr.past.push(pr.head)
  pr.head = newHead()
  pr.updated = Date.now()
}

export const urlOf = (pr: Pick<FakePr, 'repo' | 'number'>) =>
  `https://github.com/${pr.repo}/pull/${pr.number}`

const rollup = (pr: FakePr): PullRequest['checks'] =>
  pr.checks.length === 0
    ? ''
    : pr.checks.some((check) => check.state === 'failing')
      ? 'failing'
      : pr.checks.some((check) => check.state === 'pending')
        ? 'pending'
        : 'passing'

function rowOf(pr: FakePr): PullRequest {
  const verdicts = pr.reviews.map((one) => one.state)
  return {
    url: urlOf(pr),
    number: pr.number,
    title: pr.title,
    repo: pr.repo,
    author: pr.author,
    state: pr.state === 'open' && pr.draft ? 'draft' : pr.state,
    updated: pr.updated,
    branch: pr.branch,
    base: pr.base,
    added: 3,
    removed: 1,
    review: verdicts.includes('changes')
      ? 'changes'
      : verdicts.includes('approved')
        ? 'approved'
        : '',
    checks: rollup(pr),
    mine: pr.author === github.login,
    reviewing: pr.requested.includes(github.login),
  }
}

/** What the desktop host's searches find. */
function listed(folders: string[]): PullRequest[] {
  const me = github.login
  return github.prs
    .filter(
      (pr) =>
        pr.indexed &&
        (pr.author === me ||
          (pr.state === 'open' &&
            (pr.requested.includes(me) || pr.reviews.some((one) => one.who === me)))),
    )
    .map((pr) => ({
      ...rowOf(pr),
      ...(folders.length > 0 && pr.repo === REPO ? { folder: folders[0]! } : {}),
    }))
    .sort((a, b) => b.updated - a.updated)
}

const detailOf = (pr: FakePr): PullRequestDetail => ({
  url: urlOf(pr),
  body: pr.body,
  created: pr.updated - 60_000,
  commits: 1,
  comments: pr.comments.length,
  changed: 1,
  files: [{ path: 'src/app.ts', added: 3, removed: 1, kind: 'changed' }],
  labels: pr.labels,
  mergeable: pr.mergeable,
  checks: pr.checks,
  checksTotal: pr.checks.length,
  rollup: rollup(pr),
  reviews: [...pr.reviews, ...pr.requested.map((who) => ({ who, state: 'requested' as const }))],
})

const REFUSED = 'connect: network is unreachable'
const find = (repo: string, number: number) =>
  github.prs.find((pr) => pr.repo === repo && pr.number === number)

const actors = (logins: string[]) => logins.map((login) => ({ login }))

/** TasteCode's server's read of it: what the engine takes from it. */
const serverDetail = (pr: FakePr) => ({
  headRefOid: pr.head,
  state: pr.state.toUpperCase(),
  isDraft: pr.draft,
  relationship: pr.author === github.login ? 'authored' : 'involved',
  mergeable:
    pr.mergeable === 'yes' ? 'MERGEABLE' : pr.mergeable === 'conflicts' ? 'CONFLICTING' : 'UNKNOWN',
  mergeStateStatus: pr.merge,
  mergeMethods: { merge: true, squash: true, rebase: true, deleteBranchOnMerge: false },
  permissions: { canPush: pr.canPush, canAdmin: false },
  ...(pr.autoMerge ? { autoMerge: { mergeMethod: pr.autoMerge.toUpperCase() } } : {}),
  checks: pr.checks.map((check) => ({
    name: check.name,
    state:
      check.state === 'failing' ? 'failure' : check.state === 'pending' ? 'pending' : 'success',
  })),
  baseRefName: pr.base,
  headRefName: pr.branch,
  requestedReviewers: actors(pr.requested),
  assignees: actors(pr.assignees),
  labels: pr.labels.map((name) => ({ name, color: 'ededed' })),
  ...(pr.milestone ? { milestone: pr.milestone } : {}),
})

const changed = (list: string[], add: readonly string[], remove: readonly string[]) => [
  ...list.filter((one) => !remove.includes(one)),
  ...add,
]

/** Does it, or refuses as GitHub would. */
function act(pr: FakePr, action: PullRequestAction): string {
  const bound = (head: string | undefined) => {
    if (head !== pr.head) throw new Error('Head branch was modified. Review and try again.')
  }
  const me = github.login
  switch (action.type) {
    case 'merge':
      bound(action.expectedHeadOid)
      if (pr.state !== 'open' || pr.draft || pr.merge === 'BLOCKED' || pr.mergeable !== 'yes')
        throw new Error('Pull request is not mergeable')
      pr.state = 'merged'
      pr.mergedBy = action.method
      pr.updated = Date.now()
      return 'Pull request merged'
    case 'enable_auto_merge':
      bound(action.expectedHeadOid)
      if (pr.merge === 'CLEAN') throw new Error('Pull request is in clean status')
      pr.autoMerge = action.method
      return 'Auto-merge enabled'
    case 'disable_auto_merge':
      delete pr.autoMerge
      return 'Auto-merge disabled'
    case 'comment':
      pr.comments.push(action.body)
      pr.updated = Date.now()
      return 'Comment posted'
    case 'review':
      if (pr.author === me) throw new Error('Can not approve your own pull request')
      // GitHub takes a review of any commit the pull request has.
      if (![pr.head, ...pr.past].includes(action.commitId ?? ''))
        throw new Error('Unprocessable Entity (HTTP 422)')
      pr.requested = pr.requested.filter((who) => who !== me)
      pr.reviews = [
        ...pr.reviews.filter((one) => one.who !== me),
        {
          who: me,
          state: action.verdict === 'approve' ? 'approved' : 'changes',
          ...(action.commitId ? { commit: action.commitId } : {}),
        },
      ]
      pr.updated = Date.now()
      return action.verdict === 'approve' ? 'Pull request approved' : 'Changes requested'
    case 'close':
      pr.state = 'closed'
      pr.updated = Date.now()
      return 'Pull request closed'
    case 'reopen':
      pr.state = 'open'
      pr.updated = Date.now()
      return 'Pull request reopened'
    case 'set_draft':
      pr.draft = action.draft
      pr.updated = Date.now()
      return action.draft ? 'Converted to draft' : 'Ready for review'
    case 'update_branch':
      pushTo(pr)
      pr.merge = 'CLEAN'
      return 'Pull request branch updated'
    case 'rerun_checks':
      pr.checks = pr.checks.map((check) =>
        !action.failedOnly || check.state === 'failing' ? { ...check, state: 'pending' } : check,
      )
      return 'Checks started again'
    case 'update_metadata':
      pr.requested = changed(pr.requested, action.addReviewers, action.removeReviewers)
      pr.assignees = changed(pr.assignees, action.addAssignees, action.removeAssignees)
      pr.labels = changed(pr.labels, action.addLabels, action.removeLabels)
      if (action.baseRefName) pr.base = action.baseRefName
      if (action.milestone === null) delete pr.milestone
      else if (action.milestone) pr.milestone = action.milestone
      pr.updated = Date.now()
      return 'Pull request updated'
    default:
      throw new Error(`The stand-in has no ${action.type}`)
  }
}

/** The server's methods the page's half of the engine calls. */
async function serve(method: string, params: unknown): Promise<unknown> {
  if (github.down || github.refusing) throw new Error(REFUSED)
  const { repository, number, action } = params as {
    repository: string
    number: number
    action: PullRequestAction
  }
  if (method === 'pullRequests.metadataOptions')
    return {
      repository,
      reviewers: actors(['you', 'mara', 'jules']),
      assignees: actors(['you', 'mara', 'jules']),
      labels: ['bug', 'docs'].map((name) => ({ name, color: 'ededed' })),
      milestones: [{ title: 'v1', number: 1 }],
      baseBranches: ['main', 'next'],
      unavailable: [],
    }
  const pr = find(repository, number)
  if (!pr) throw new Error('Could not resolve to a PullRequest')
  if (method === 'pullRequests.checkout') {
    if (github.working)
      throw new Error(
        'Chats are still working in this folder. Wait for them to finish or stop them, then try again.',
      )
    // As gh does with a fork's branch named like the default one.
    const branch = pr.branch === 'main' ? `${pr.author}/main` : pr.branch
    github.folders.set((params as { path: string }).path, branch)
    return { branch }
  }
  if (method === 'pullRequests.detail') return serverDetail(pr)
  if (method === 'pullRequests.action') return { ok: true, message: act(pr, action) }
  throw new Error(`unknown method ${method}`)
}

const listeners = new Set<(message: HostMessage) => void>()
const tell = (message: HostMessage) => {
  for (const listener of listeners) listener(message)
}
const engine = createPrService({
  connection: { request: serve } as unknown as Connection,
  emit: tell as never,
})

/** What the desktop host answers. */
function hostAnswer(message: ClientMessage): HostMessage | null {
  switch (message.type) {
    case 'prs.list': {
      const { id } = message as { id?: string }
      const to = id === undefined ? {} : { id }
      return (
        github.down
          ? { type: 'prs.list', ...to, state: 'failed', prs: [], error: REFUSED }
          : {
              type: 'prs.list',
              ...to,
              state: 'ok',
              prs: listed(message.folders),
              login: github.login,
            }
      ) as HostMessage
    }
    case 'prs.detail': {
      if (github.down) return { type: 'prs.detail', id: message.id, error: REFUSED }
      const pr = find(message.repo, message.number)
      return pr
        ? { type: 'prs.detail', id: message.id, detail: detailOf(pr), row: rowOf(pr) }
        : { type: 'prs.detail', id: message.id, error: 'GitHub didn’t find it.' }
    }
    case 'github.switch':
      github.login = message.login
      return { type: 'github.done', id: message.id, ok: true }
    default:
      return null
  }
}

function send(message: ClientMessage) {
  github.sent.push(message)
  if (
    message.type === 'pr.read' ||
    message.type === 'pr.act' ||
    message.type === 'pr.checkout' ||
    message.type === 'pr.options'
  )
    return engine.handle(message)
  // What it is when it's asked, however long the answer takes.
  const answer = hostAnswer(message)
  if (!answer) return
  const give = () => tell(answer)
  if (github.hold === message.type) github.held.push(give)
  else void Promise.resolve().then(give)
}

let asked = 0
/** Stands in for `host.ts`. */
export const hostStandIn = {
  host: {
    available: true,
    engine: true,
    demo: false,
    send,
    on(listener: (message: HostMessage) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
  request: (make: (id: string) => ClientMessage, reply: string) => {
    const id = `ask-${++asked}`
    return new Promise((resolve) => {
      const stop = hostStandIn.host.on((message) => {
        if (message.type !== reply || !('id' in message) || message.id !== id) return
        stop()
        resolve(message)
      })
      send(make(id))
    })
  },
}

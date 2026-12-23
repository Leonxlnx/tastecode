/**
 * The `pr.*` messages: acting on a pull request from its page, answered by TasteCode's
 * server (`pullRequests.detail`, `pullRequests.action`), which owns the gh command lines.
 * The desktop host only reads pull requests (`prs.list`, `prs.detail`); it writes nothing.
 *
 * What it does is the classic client's pull request page (apps/web
 * ui/pull-requests/PullRequestDetailPane.tsx): a merge, an auto-merge and a review are bound
 * to the head commit the person was shown, so GitHub refuses them if the branch has moved
 * since; the repository's own setting deletes a merged branch (gh's `--delete-branch` would
 * also touch a local checkout); a comment that isn't a verdict goes on the conversation.
 */
import type {
  PrAction,
  PrClientMessage,
  PrMergeMethod,
  PrOptions,
  PrState,
} from '@yolren/contracts'
import type {
  PullRequestAction,
  PullRequestDetail,
  PullRequestMetadataOptions,
} from '../core/dev-prs'
import { PRODUCT_NAME } from '../../product'
import type { Connection, Emit } from '../core/types'

/** The words this half says itself; the server's own (gh's, GitHub's) pass through. */
export const PR_WORDS = {
  /** A server from before these methods. */
  unsupported: `${PRODUCT_NAME}’s server can’t do this yet.`,
  read: 'GitHub didn’t answer.',
  act: 'That didn’t work.',
  checkout: 'It couldn’t be checked out.',
  /** Something the window sent that isn't a pull request. */
  wrong: 'That isn’t a pull request.',
  /** A comment or a change request with nothing in it. */
  empty: 'Say something first.',
} as const

/** The server's reason in words to show; its own sentences pass through. */
export function said(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (/^unknown method\b/i.test(text)) return PR_WORDS.unsupported
  return text.trim() || fallback
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const isTarget = (repo: unknown, number: unknown): repo is string =>
  typeof repo === 'string' &&
  REPO.test(repo) &&
  !repo.split('/').some((part) => part === '.' || part === '..') &&
  Number.isInteger(number) &&
  (number as number) > 0

/** The ways GitHub's merge box offers them, in its order. */
const METHODS: PrMergeMethod[] = ['merge', 'squash', 'rebase']
const isMethod = (value: unknown): value is PrMergeMethod =>
  METHODS.includes(value as PrMergeMethod)

/** What can be done to it, from the server's read of the pull request. */
export function stateOf(detail: PullRequestDetail): PrState {
  const auto = detail.autoMerge?.mergeMethod.toLowerCase()
  return {
    head: detail.headRefOid,
    state: detail.state === 'MERGED' ? 'merged' : detail.state === 'CLOSED' ? 'closed' : 'open',
    draft: detail.isDraft,
    mine: detail.relationship === 'authored',
    mergeable:
      detail.mergeable === 'MERGEABLE'
        ? 'yes'
        : detail.mergeable === 'CONFLICTING'
          ? 'conflicts'
          : 'unknown',
    ...(detail.mergeStateStatus ? { merge: detail.mergeStateStatus.toLowerCase() } : {}),
    methods: METHODS.filter((method) => detail.mergeMethods[method]),
    deletesBranch: detail.mergeMethods.deleteBranchOnMerge,
    canPush: detail.permissions.canPush,
    ...(isMethod(auto) ? { autoMerge: auto } : {}),
    checks: detail.checks.length,
    failing: detail.checks.filter((check) => check.state === 'failure').length,
    base: detail.baseRefName,
    branch: detail.headRefName,
    details: {
      base: detail.baseRefName,
      reviewers: detail.requestedReviewers.map((one) => one.login),
      assignees: detail.assignees.map((one) => one.login),
      labels: detail.labels.map((one) => one.name),
      ...(detail.milestone ? { milestone: detail.milestone } : {}),
    },
  }
}

/** What can be picked, from the server's read of the repository. */
export function optionsOf(options: PullRequestMetadataOptions): PrOptions {
  return {
    reviewers: options.reviewers.map((one) => one.login),
    assignees: options.assignees.map((one) => one.login),
    labels: options.labels.map((one) => one.name),
    milestones: options.milestones.map((one) => one.title),
    bases: options.baseBranches,
    missing: options.unavailable.map((one) => (one === 'baseBranches' ? 'bases' : one)),
  }
}

const NONE = {
  addReviewers: [],
  removeReviewers: [],
  addAssignees: [],
  removeAssignees: [],
  addLabels: [],
  removeLabels: [],
}
const names = (list: unknown) =>
  Array.isArray(list)
    ? list
        .filter((one): one is string => typeof one === 'string' && one.trim() !== '')
        .slice(0, 100)
    : []

/** The server's action for one of the window's, or why there's none. */
export function actionOf(action: PrAction): PullRequestAction | string {
  const head = 'head' in action && typeof action.head === 'string' ? action.head : ''
  switch (action.type) {
    case 'merge':
      if (!isMethod(action.method) || !head) return PR_WORDS.act
      // The repository's own setting deletes the branch: gh's flag would touch a checkout here.
      return { type: 'merge', method: action.method, deleteBranch: false, expectedHeadOid: head }
    case 'auto-merge':
      if (action.method === undefined) return { type: 'disable_auto_merge' }
      if (!isMethod(action.method) || !head) return PR_WORDS.act
      return { type: 'enable_auto_merge', method: action.method, expectedHeadOid: head }
    case 'review': {
      const body = typeof action.body === 'string' ? action.body.trim() : ''
      if (action.verdict === 'comment') return body ? { type: 'comment', body } : PR_WORDS.empty
      if (action.verdict === 'changes' && !body) return PR_WORDS.empty
      if (!head || (action.verdict !== 'approve' && action.verdict !== 'changes'))
        return PR_WORDS.act
      return {
        type: 'review',
        verdict: action.verdict === 'approve' ? 'approve' : 'request_changes',
        body,
        commitId: head,
      }
    }
    case 'close':
      return { type: 'close' }
    case 'reopen':
      return { type: 'reopen' }
    case 'draft':
      return { type: 'set_draft', draft: action.draft === true }
    case 'update-branch':
      return { type: 'update_branch', rebase: action.rebase === true }
    case 'rerun':
      return { type: 'rerun_checks', failedOnly: action.failedOnly === true }
    case 'details': {
      const add = names(action.add)
      const remove = names(action.remove)
      if (add.length + remove.length === 0) return PR_WORDS.act
      if (action.field === 'reviewers')
        return { type: 'update_metadata', ...NONE, addReviewers: add, removeReviewers: remove }
      if (action.field === 'assignees')
        return { type: 'update_metadata', ...NONE, addAssignees: add, removeAssignees: remove }
      if (action.field === 'labels')
        return { type: 'update_metadata', ...NONE, addLabels: add, removeLabels: remove }
      return PR_WORDS.act
    }
    case 'base': {
      const base = typeof action.base === 'string' ? action.base.trim() : ''
      return base ? { type: 'update_metadata', ...NONE, baseRefName: base } : PR_WORDS.act
    }
    case 'milestone': {
      const milestone = typeof action.milestone === 'string' ? action.milestone.trim() : null
      return { type: 'update_metadata', ...NONE, milestone: milestone || null }
    }
    default:
      return PR_WORDS.act
  }
}

export function createPrService(deps: { connection: Connection; emit: Emit }): {
  handle(message: PrClientMessage): void
} {
  const { connection, emit } = deps
  const request = connection.request

  async function read(id: string, repo: unknown, number: unknown, fresh: boolean) {
    if (!isTarget(repo, number)) return emit({ type: 'pr.state', id, error: PR_WORDS.wrong })
    try {
      const detail = await request('pullRequests.detail', {
        repository: repo,
        number: number as number,
        ...(fresh ? { refresh: true } : {}),
      })
      emit({ type: 'pr.state', id, state: stateOf(detail) })
    } catch (error) {
      emit({ type: 'pr.state', id, error: said(error, PR_WORDS.read) })
    }
  }

  async function choices(id: string, repo: unknown) {
    if (!isTarget(repo, 1)) return emit({ type: 'pr.choices', id, error: PR_WORDS.wrong })
    try {
      const options = await request('pullRequests.metadataOptions', { repository: repo })
      emit({ type: 'pr.choices', id, options: optionsOf(options) })
    } catch (error) {
      emit({ type: 'pr.choices', id, error: said(error, PR_WORDS.read) })
    }
  }

  async function act(id: string, repo: unknown, number: unknown, action: PrAction) {
    if (!isTarget(repo, number))
      return emit({ type: 'pr.done', id, ok: false, error: PR_WORDS.wrong })
    const mapped = action && typeof action === 'object' ? actionOf(action) : PR_WORDS.act
    if (typeof mapped === 'string') return emit({ type: 'pr.done', id, ok: false, error: mapped })
    try {
      const { message } = await request('pullRequests.action', {
        repository: repo,
        number: number as number,
        action: mapped,
      })
      emit({ type: 'pr.done', id, ok: true, message })
    } catch (error) {
      emit({ type: 'pr.done', id, ok: false, error: said(error, PR_WORDS.act) })
    }
  }

  async function checkout(id: string, cwd: unknown, repo: unknown, number: unknown) {
    if (!isTarget(repo, number) || typeof cwd !== 'string' || !cwd)
      return emit({ type: 'pr.done', id, ok: false, error: PR_WORDS.wrong })
    try {
      const { branch } = await request('pullRequests.checkout', {
        path: cwd,
        repository: repo,
        number: number as number,
      })
      emit({ type: 'pr.done', id, ok: true, branch })
    } catch (error) {
      emit({ type: 'pr.done', id, ok: false, error: said(error, PR_WORDS.checkout) })
    }
  }

  return {
    handle(message) {
      switch (message.type) {
        case 'pr.read':
          return void read(String(message.id), message.repo, message.number, message.fresh === true)
        case 'pr.act':
          return void act(String(message.id), message.repo, message.number, message.action)
        case 'pr.checkout':
          return void checkout(String(message.id), message.cwd, message.repo, message.number)
        case 'pr.options':
          return void choices(String(message.id), message.repo)
      }
    },
  }
}

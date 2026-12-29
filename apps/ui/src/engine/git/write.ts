/**
 * The `repo.*` messages: commit, push and open a pull request from the right panel's
 * Changes, answered by TasteCode's server (`workspace.commit`, `workspace.commitFiles`,
 * `workspace.undoCommit`, `workspace.createBranch`, `workspace.push`, `workspace.stopWrites`,
 * `backgroundModel.generateCommitMessage`, `pullRequests.forCheckout`,
 * `pullRequests.create`), which owns the git and gh command lines. The desktop host only
 * reads git; it writes nothing.
 *
 * What it does is the classic client's Review tool's (apps/web ui/workspace/review-git.ts and
 * WorkspaceReview.tsx): commit every change shown, new files included; push the branch, or
 * publish one never pushed; offer a pull request only from a branch pushed to origin under
 * its own name and up to date.
 */
import type {
  RepoClientMessage,
  RepoHostMessage,
  RepoPullRequest,
  RepoState,
} from '@yolren/contracts'
import { PRODUCT_NAME } from '../../product'
import { createLocal } from '../chat/local'
import type { CheckoutPullRequest, CheckoutPullRequestResult } from '../core/dev-git'
import type { Connection, Emit, Kept, ProjectsStore } from '../core/types'

/** The words this half says itself; the server's own (git's, gh's) pass through. */
export const REPO_WORDS = {
  /** A server from before these methods. */
  unsupported: `${PRODUCT_NAME}’s server can’t do this yet.`,
  draft: 'The message couldn’t be drafted.',
  commit: 'It couldn’t be committed.',
  undo: 'The commit couldn’t be undone.',
  branch: 'The branch couldn’t be started.',
  push: 'It couldn’t be pushed.',
  pr: 'The pull request couldn’t be opened.',
  read: 'The branch couldn’t be read.',
  /** A commit git refused for want of a name and e-mail: what to do, then the two commands,
      each on a line of its own (the commit box shows them so). QA round 10, bug 7. */
  identity: [
    'Git doesn’t know your name and e-mail yet. Set them once in a terminal, then commit again:',
    'git config --global user.name "Your Name"',
    'git config --global user.email "you@example.com"',
  ].join('\n'),
} as const

/** Git's own answer when it has no user.name or user.email to sign a commit with (its ident.c:
    "Author identity unknown", "*** Please tell me who you are.", "unable to auto-detect email
    address", "empty ident name"). */
export const noIdentity = (text: string): boolean =>
  /Author identity unknown|Please tell me who you are|unable to auto-detect email address|empty ident name/i.test(
    text,
  )

/** Where the server's lookup couldn't reach a branch at all: nothing to push or open. */
const NO_BRANCH = new Set(['not_git', 'no_branch', 'detached'])
/** Where gh couldn't answer: a push still works, a pull request doesn't. */
const NO_GITHUB = new Set(['gh_missing', 'signed_out'])

const GITHUB: Partial<Record<string, RepoState['github']>> = {
  gh_missing: 'no-gh',
  signed_out: 'signed-out',
  no_remote: 'no-github',
  failed: 'failed',
}

/** GitHub's review decision in the window's words. */
const REVIEW: Record<
  NonNullable<CheckoutPullRequest['reviewDecision']>,
  NonNullable<RepoPullRequest['review']>
> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'required',
}

function pullRequestOf(pr: CheckoutPullRequest): RepoPullRequest {
  const state =
    pr.state === 'MERGED'
      ? 'merged'
      : pr.state === 'CLOSED'
        ? 'closed'
        : pr.isDraft
          ? 'draft'
          : 'open'
  // A merged or closed one's checks and review no longer decide anything.
  const open = state === 'open' || state === 'draft'
  const checks = open ? pr.checks : undefined
  const review = open && pr.reviewDecision ? REVIEW[pr.reviewDecision] : undefined
  return {
    repo: pr.repository,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state,
    checks: checks && checks !== 'none' ? checks : '',
    ...(review ? { review } : {}),
    branch: pr.headRefName,
    ...(pr.baseRefName ? { base: pr.baseRefName } : {}),
  }
}

/** What the server's lookup offers for the folder's branch (the classic `reviewGitState`). */
export function stateOf(checkout: CheckoutPullRequestResult | undefined): RepoState {
  if (!checkout) return {}
  const github = checkout.reason ? GITHUB[checkout.reason] : undefined
  if (!checkout.branch || (checkout.reason && NO_BRANCH.has(checkout.reason)))
    return github ? { github } : {}
  const { branch, upstream, ahead = 0, repository, defaultBranch, target } = checkout
  // A fork's pull requests go where it was forked from.
  const base = target ? target.defaultBranch : defaultBranch
  const pr = checkout.available && checkout.pullRequest ? checkout.pullRequest : undefined
  // The server pushes a branch to one of its own name, whatever it tracks: a branch made from
  // origin/main tracks that one, and is on no remote yet under its own.
  // A checked out pull request goes to that one's own branch ("mara:feature", "pull request #7":
  // no branch of a remote is written so).
  const pulled = upstream !== undefined && /[: ]/.test(upstream)
  const [remote, ...tracked] = !pulled && upstream?.includes('/') ? upstream.split('/') : []
  const own = pulled || tracked.join('/') === branch
  // A branch never pushed is published to origin, which only a GitHub checkout is known to
  // have; another host needs its first push from a terminal.
  const push =
    own && upstream
      ? ahead > 0
        ? { ahead, upstream }
        : undefined
      : repository || remote
        ? { ahead: 0, ...(remote ? { remote } : {}) }
        : undefined
  // gh finds the head by name on origin, so only a branch pushed there under its own name
  // and fully up to date can open one.
  const canCreate =
    repository !== undefined &&
    branch !== defaultBranch &&
    upstream === `origin/${branch}` &&
    ahead === 0 &&
    pr?.state !== 'OPEN' &&
    !(checkout.reason && NO_GITHUB.has(checkout.reason))
  return {
    branch,
    ...(checkout.headOid ? { headOid: checkout.headOid } : {}),
    ...(push ? { push } : {}),
    ...(canCreate ? { create: { branch, ...(base ? { base } : {}) } } : {}),
    ...(target ? { into: { repo: target.repository, ...(base ? { base } : {}) } } : {}),
    ...(pr ? { pr: pullRequestOf(pr) } : {}),
    ...(github ? { github } : {}),
    ...(defaultBranch ? { defaultBranch } : {}),
  }
}

/** The server's reason in words to show; its own sentences pass through. */
export function said(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (/^unknown method\b/i.test(text)) return REPO_WORDS.unsupported
  return text.trim() || fallback
}

/** A path as compared: one kind of slash, no slash at the end, and a Windows drive's case. */
const keyOf = (path: string) => {
  const flat = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-z]:\//i.test(flat) ? flat.toLowerCase() : flat
}
const same = (one: string, other: string) => keyOf(one) === keyOf(other)

export function createRepoService(deps: {
  connection: Connection
  projects: ProjectsStore
  kept: Kept
  emit: Emit
}): { handle(message: RepoClientMessage): void } {
  const { connection, projects, emit } = deps
  const local = createLocal(deps.kept)

  /** The server's id for the window's chat: its own, or the one the chat half kept. */
  function threadOf(chat: string): string | undefined {
    // The chat half may have named a new chat since this read the aliases.
    local.reload()
    return local.aliased(chat) ?? (projects.session(chat) ? chat : undefined)
  }

  /**
   * The server's place for a folder: a project it knows (told about it now if it doesn't),
   * and the chat when the chat works in that folder. A chat in a checkout of its own works in
   * that checkout: the server commits, pushes and ships there, never in the project folder.
   * A chat's checkout is never told to the server as a project of its own.
   */
  async function placeOf(
    path: string,
    chat: string | undefined,
  ): Promise<{ projectPath: string; threadId?: string }> {
    if (!projects.known) await projects.refresh()
    const thread = chat ? threadOf(chat) : undefined
    const entry = thread ? projects.session(thread) : undefined
    if (entry?.session.worktreePath !== undefined && same(entry.session.worktreePath, path))
      return { projectPath: entry.project.path, threadId: entry.session.id }
    // A checkout named without its chat (or for another chat): its own chat's, so a write
    // there stays in it and the checkout is not added as a project.
    for (const project of projects.projects())
      for (const session of project.sessions)
        if (session.worktreePath !== undefined && same(session.worktreePath, path))
          return { projectPath: project.path, threadId: session.id }
    const known = projects.projects().find((project) => same(project.path, path))
    const projectPath = known
      ? known.path
      : (await connection.request('projects.add', { path })).path
    const inFolder =
      entry !== undefined && same(entry.project.path, projectPath) && !entry.session.worktreeBranch
    return { projectPath, ...(inFolder && thread ? { threadId: thread } : {}) }
  }

  const answer = (message: RepoHostMessage) => emit(message)

  async function read(message: Extract<RepoClientMessage, { type: 'repo.read' }>) {
    try {
      const place = await placeOf(message.path, message.inChat)
      const checkout = await connection.request('pullRequests.forCheckout', {
        ...place,
        ...(message.fresh ? { refresh: true } : {}),
      })
      answer({ type: 'repo.state', id: message.id, state: stateOf(checkout) })
    } catch (error) {
      // A server without the lookup still commits; it just offers no push.
      answer({ type: 'repo.state', id: message.id, state: {}, error: said(error, REPO_WORDS.read) })
    }
  }

  async function draft(message: Extract<RepoClientMessage, { type: 'repo.draft' }>) {
    try {
      const place = await placeOf(message.path, message.inChat)
      const { message: text } = await connection.request('backgroundModel.generateCommitMessage', {
        ...place,
        ...(message.files ? { files: message.files } : {}),
        ...(message.without ? { without: message.without } : {}),
      })
      answer({ type: 'repo.drafted', id: message.id, message: text })
    } catch (error) {
      answer({ type: 'repo.drafted', id: message.id, error: said(error, REPO_WORDS.draft) })
    }
  }

  async function commit(message: Extract<RepoClientMessage, { type: 'repo.commit' }>) {
    try {
      const place = await placeOf(message.path, message.inChat)
      // Changes lists new files, so committing what it shows takes them too.
      const done = message.files
        ? await connection.request('workspace.commitFiles', {
            ...place,
            message: message.message,
            files: message.files,
            ...(message.without ? { without: message.without } : {}),
          })
        : await connection.request('workspace.commit', {
            ...place,
            message: message.message,
            includeUntracked: true,
          })
      answer({
        type: 'repo.committed',
        id: message.id,
        commit: done.commit,
        ...(done.branch ? { branch: done.branch } : {}),
      })
    } catch (error) {
      const text = said(error, REPO_WORDS.commit)
      answer({
        type: 'repo.committed',
        id: message.id,
        error: noIdentity(text) ? REPO_WORDS.identity : text,
      })
    }
  }

  async function undo(message: Extract<RepoClientMessage, { type: 'repo.undo' }>) {
    try {
      const place = await placeOf(message.path, message.inChat)
      await connection.request('workspace.undoCommit', { ...place, commit: message.commit })
      answer({ type: 'repo.undone', id: message.id })
    } catch (error) {
      answer({ type: 'repo.undone', id: message.id, error: said(error, REPO_WORDS.undo) })
    }
  }

  async function branch(message: Extract<RepoClientMessage, { type: 'repo.branch' }>) {
    try {
      const place = await placeOf(message.path, message.inChat)
      const done = await connection.request('workspace.createBranch', {
        ...place,
        branch: message.branch,
      })
      answer({ type: 'repo.branched', id: message.id, branch: done.branch })
    } catch (error) {
      answer({ type: 'repo.branched', id: message.id, error: said(error, REPO_WORDS.branch) })
    }
  }

  async function push(message: Extract<RepoClientMessage, { type: 'repo.push' }>) {
    try {
      const place = await placeOf(message.path, message.inChat)
      const done = await connection.request('workspace.push', {
        ...place,
        ...(message.expectedCheckout ? { expectedCheckout: message.expectedCheckout } : {}),
      })
      answer({ type: 'repo.pushed', id: message.id, branch: done.branch, remote: done.remote })
    } catch (error) {
      answer({ type: 'repo.pushed', id: message.id, error: said(error, REPO_WORDS.push) })
    }
  }

  async function stop(message: Extract<RepoClientMessage, { type: 'repo.stop' }>) {
    // A server from before this, or no commit running any more: nothing to say.
    await placeOf(message.path, message.inChat)
      .then((place) => connection.request('workspace.stopWrites', place))
      .catch(() => undefined)
  }

  async function open(message: Extract<RepoClientMessage, { type: 'repo.pr' }>) {
    try {
      const place = await placeOf(message.path, message.inChat)
      const made = await connection.request('pullRequests.create', {
        ...place,
        title: message.title,
        body: message.body,
        draft: message.draft,
        ...(message.base ? { base: message.base } : {}),
        ...(message.repo ? { repository: message.repo } : {}),
      })
      answer({
        type: 'repo.opened',
        id: message.id,
        pr: { repo: made.repository, number: made.number, url: made.url },
      })
    } catch (error) {
      answer({ type: 'repo.opened', id: message.id, error: said(error, REPO_WORDS.pr) })
    }
  }

  return {
    handle(message) {
      switch (message.type) {
        case 'repo.read':
          return void read(message)
        case 'repo.draft':
          return void draft(message)
        case 'repo.commit':
          return void commit(message)
        case 'repo.undo':
          return void undo(message)
        case 'repo.branch':
          return void branch(message)
        case 'repo.push':
          return void push(message)
        case 'repo.stop':
          return void stop(message)
        case 'repo.pr':
          return void open(message)
      }
    },
  }
}

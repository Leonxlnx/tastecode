/**
 * Ship: commit what Changes shows, push the branch and open its pull request in one go, from
 * the foot of Changes. Each step is one of the foot's own `repo.*` messages (engine/git/write.ts),
 * so the server does the git and gh work and no agent turn is needed, whichever agent the chat
 * runs on.
 *
 * Safe by construction: on the repository's default branch a new branch is started first (the
 * uncommitted changes go with it), nothing is ever forced and no hook is skipped (the server's
 * commit and push never do either). The chain stops at the first step that fails and says
 * which; what was already done stays done (a commit stays a commit). Without a remote it
 * stops after the commit, without GitHub after the push, each with what to do.
 */
import type { ClientMessage, HostMessage, RepoState } from '@yolren/contracts'
import type { Chosen } from './foot'

export type ShipStep = 'branch' | 'commit' | 'push' | 'pr'

/** What the person confirmed in the form. */
export type ShipPlan = Partial<Chosen> & {
  /** A new branch to start first: set when the folder is on its default branch. */
  branch?: string
  message: string
  draft: boolean
  /** Where the form said the pull request goes, when that isn't the folder's own repository. */
  into?: RepoState['into']
}

/** Why the chain ended early without anything failing. */
export type ShipStop = 'no-remote' | 'no-gh' | 'signed-out' | 'no-github' | 'not-ready'

export type ShipResult = {
  /** The steps that finished, in order. */
  done: ShipStep[]
  commit?: string
  /** The branch the work is on now. */
  branch?: string
  remote?: string
  /** The pull request opened, or the open one the push went to. */
  pr?: { repo: string; number: number; url: string; existing?: true }
  /** The step that failed and why, in the server's words. */
  failed?: { step: ShipStep; error: string }
  stopped?: ShipStop
  /** The pull request's base, when one was opened. */
  base?: string
}

type Ask = <K extends HostMessage['type']>(
  make: (id: string) => ClientMessage,
  reply: K,
) => Promise<Extract<HostMessage, { type: K }>>

/** The words of Ship, in one place. */
export const SHIP_WORDS = {
  ship: 'Ship',
  shipHint: 'Commit, push and open a pull request',
  newBranch: 'New branch',
  branchHint: (base: string) => `Goes on a new branch, so ${base} stays as it is.`,
  message: 'Commit message and pull request',
  asDraft: 'As a draft',
  cancel: 'Cancel',
  steps: {
    branch: 'Start branch',
    commit: 'Commit',
    push: 'Push',
    pr: 'Open pull request',
  } satisfies Record<ShipStep, string>,
  failed: (step: ShipStep) =>
    ({
      branch: 'The new branch couldn’t be started. Nothing was committed.',
      commit: 'The commit didn’t go through. Nothing was pushed.',
      push: 'Committed, but the push didn’t go through.',
      pr: 'Committed and pushed, but the pull request couldn’t be opened.',
    })[step],
  stopped: {
    'no-remote': 'Committed. This repository has no remote, so there is nowhere to push.',
    'no-gh': 'Committed and pushed. Install the GitHub CLI (gh) to open the pull request.',
    'signed-out':
      'Committed and pushed. Sign in to GitHub in Settings, then open the pull request here.',
    'no-github': 'Committed and pushed. The remote isn’t on GitHub, so no pull request was opened.',
    'not-ready': 'Committed and pushed. The branch can’t open a pull request yet.',
  } satisfies Record<ShipStop, string>,
  opened: (number: number) => `Shipped: pull request #${number} is open.`,
  pushedTo: (number: number) => `Shipped: pushed to pull request #${number}.`,
  noBranch: 'Name the new branch.',
  sameBranch: 'Pick a new name: that is the default branch.',
  fallback: 'That didn’t work.',
} as const

/** The usual names of a default branch, for a folder with no GitHub remote whose default
    nobody can tell (no remote at all, say, where nothing is pushed anyway). */
const USUAL_DEFAULTS = ['main', 'master', 'trunk', 'develop']

/** Whether `branch` has to be left before Ship commits: the repository's default branch, or
    any branch of a GitHub repository whose default nobody can tell. The server asks the remote
    when git has no origin HEAD (a repository that was never cloned), and that can fail; Ship
    then never pushes straight to a branch that may be the default one. */
export function onDefaultBranch(
  branch: string | undefined,
  state: RepoState | null,
): string | undefined {
  if (!branch) return undefined
  if (state?.defaultBranch) return state.defaultBranch === branch ? branch : undefined
  if (state?.github === 'no-github') return USUAL_DEFAULTS.includes(branch) ? branch : undefined
  return branch
}

/** Where a pull request goes, in words: the branch, and the repository too when the folder's own
    is a fork of it. */
export const goalOf = (state: Pick<RepoState, 'into'> | null, base: string | undefined) =>
  state?.into ? [state.into.repo, state.into.base].filter(Boolean).join(':') : base

/** A branch name from a chat's title: lower case, words joined by dashes, at most 48 letters,
    nothing git refuses in a name. An empty title gives `ship`. */
export function branchFrom(title: string | undefined): string {
  const words = (title ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  let name = ''
  for (const word of words) {
    const next = name ? `${name}-${word}` : word
    if (next.length > 48) break
    name = next
  }
  return name || (words[0]?.slice(0, 48) ?? '') || 'ship'
}

/** Whether a typed branch name can be offered to git: the server checks it for real. */
export function branchProblem(name: string, base: string | undefined): string | null {
  const plain = name.trim()
  if (!plain) return SHIP_WORDS.noBranch
  if (base && plain === base) return SHIP_WORDS.sameBranch
  return null
}

/**
 * Runs the chain. `place` is the folder (and the chat, when it works there) every `repo.*`
 * message names. `onStep` hears each step as it starts.
 */
export async function ship(
  plan: ShipPlan,
  place: { path: string; inChat?: string },
  ask: Ask,
  onStep: (step: ShipStep) => void = () => undefined,
): Promise<ShipResult> {
  const result: ShipResult = { done: [] }

  if (plan.branch) {
    onStep('branch')
    const made = await ask(
      (id) => ({ type: 'repo.branch', id, ...place, branch: plan.branch!.trim() }),
      'repo.branched',
    )
    if (made.error || !made.branch)
      return { ...result, failed: { step: 'branch', error: made.error ?? SHIP_WORDS.fallback } }
    result.done.push('branch')
    result.branch = made.branch
  }

  onStep('commit')
  const committed = await ask(
    (id) => ({
      type: 'repo.commit',
      id,
      ...place,
      message: plan.message,
      ...(plan.files ? { files: plan.files } : {}),
      ...(plan.without ? { without: plan.without } : {}),
    }),
    'repo.committed',
  )
  if (committed.error || !committed.commit)
    return {
      ...result,
      failed: { step: 'commit', error: committed.error ?? SHIP_WORDS.fallback },
    }
  result.done.push('commit')
  result.commit = committed.commit
  if (committed.branch) result.branch = committed.branch

  onStep('push')
  const pushed = await ask(
    (id) => ({
      type: 'repo.push',
      id,
      ...place,
      ...(committed.branch && committed.commit
        ? { expectedCheckout: { branch: committed.branch, headOid: committed.commit } }
        : {}),
    }),
    'repo.pushed',
  )
  if (pushed.error || !pushed.branch || !pushed.remote) {
    const error = pushed.error ?? SHIP_WORDS.fallback
    // No remote at all: not a failure, there is just nowhere to push.
    if (/no remote to push to/i.test(error)) return { ...result, stopped: 'no-remote' }
    return { ...result, failed: { step: 'push', error } }
  }
  result.done.push('push')
  result.branch = pushed.branch
  result.remote = pushed.remote

  onStep('pr')
  // GitHub asked again: the branch was just pushed and may be new there.
  const read = await ask((id) => ({ type: 'repo.read', id, ...place, fresh: true }), 'repo.state')
  const state = read.state
  const pr = state.pr
  if (pr && (pr.state === 'open' || pr.state === 'draft')) {
    result.done.push('pr')
    return { ...result, pr: { repo: pr.repo, number: pr.number, url: pr.url, existing: true } }
  }
  const github = state.github
  if (github === 'no-gh' || github === 'signed-out' || github === 'no-github')
    return { ...result, stopped: github }
  if (!state.create) {
    if (read.error) return { ...result, failed: { step: 'pr', error: read.error } }
    return { ...result, stopped: 'not-ready' }
  }
  // What the form said, not what this read says: the server refuses to open it anywhere else.
  const base = plan.into ? plan.into.base : state.create.base
  const { title, body } = pullRequestOf(plan.message)
  const opened = await ask(
    (id) => ({
      type: 'repo.pr',
      id,
      ...place,
      title,
      body,
      draft: plan.draft,
      ...(base ? { base } : {}),
      ...(plan.into ? { repo: plan.into.repo } : {}),
    }),
    'repo.opened',
  )
  if (opened.error || !opened.pr)
    return { ...result, failed: { step: 'pr', error: opened.error ?? SHIP_WORDS.fallback } }
  result.done.push('pr')
  return { ...result, pr: opened.pr, ...(base ? { base } : {}) }
}

/** A commit message as a pull request: its first line the title, the rest the body. */
export function pullRequestOf(message: string) {
  const lines = message.replace(/\r\n?/g, '\n').trim().split('\n')
  return { title: lines[0]?.trim() ?? '', body: lines.slice(1).join('\n').trim() }
}

/** The line that ends a run: what happened, in words. */
export function shipSummary(result: ShipResult): string {
  if (result.failed) return SHIP_WORDS.failed(result.failed.step)
  if (result.stopped) return SHIP_WORDS.stopped[result.stopped]
  if (result.pr)
    return result.pr.existing
      ? SHIP_WORDS.pushedTo(result.pr.number)
      : SHIP_WORDS.opened(result.pr.number)
  return SHIP_WORDS.fallback
}

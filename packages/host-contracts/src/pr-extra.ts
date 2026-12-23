/**
 * Acting on a pull request from its page: merge (or let GitHub merge it once it may), review,
 * close or reopen, draft or ready, bring its branch up to date, run its checks again. The
 * desktop host reads pull requests (`prs.list`, `prs.detail`); TasteCode's server writes
 * them, through the GitHub CLI signed in as you, and answers these through the engine.
 */

export type PrMergeMethod = 'merge' | 'squash' | 'rebase'

/** What can be done to a pull request, as GitHub has it now. */
export type PrState = {
  /** The head commit read here. A merge or a review is bound to it: if the branch has moved
      since, GitHub refuses, so nothing is merged or approved unseen. */
  head: string
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  /** You opened it: GitHub takes no approval or change request from its author. */
  mine: boolean
  mergeable: 'yes' | 'conflicts' | 'unknown'
  /** What GitHub's merge box says (`mergeStateStatus`): `blocked` (a review or check it
      requires), `behind` (its base moved on), `clean`, … Lower case; absent when unknown. */
  merge?: string
  /** The ways the repository allows, in GitHub's order of preference here. */
  methods: PrMergeMethod[]
  /** The repository deletes a merged pull request's branch by itself. */
  deletesBranch: boolean
  /** You may merge, close and change it (write access). */
  canPush: boolean
  /** It merges by itself once it may, this way. */
  autoMerge?: PrMergeMethod
  /** Its checks, and how many of them failed. */
  checks: number
  failing: number
  base: string
  branch: string
  /** Who and what it's tagged with (the page's Details). */
  details: PrDetails
}

/** Who's asked to review it, who it's assigned to, its labels and milestone, and the branch
    it goes into, as GitHub has them now. */
export type PrDetails = {
  base: string
  /** Asked for a review and not answered yet: their login. */
  reviewers: string[]
  assignees: string[]
  labels: string[]
  milestone?: string
}

/** What can be picked for a repository's pull requests (`missing`: lists GitHub kept back). */
export type PrOptions = {
  reviewers: string[]
  assignees: string[]
  labels: string[]
  milestones: string[]
  bases: string[]
  missing: ('reviewers' | 'assignees' | 'labels' | 'milestones' | 'bases')[]
}

/** What to do. `head`: the head commit shown, from `PrState`. */
export type PrAction =
  | { type: 'merge'; method: PrMergeMethod; head: string }
  /** `method` turns it on; none turns it off. */
  | { type: 'auto-merge'; method?: PrMergeMethod; head: string }
  | { type: 'review'; verdict: 'comment' | 'approve' | 'changes'; body: string; head: string }
  | { type: 'close' }
  | { type: 'reopen' }
  | { type: 'draft'; draft: boolean }
  | { type: 'update-branch'; rebase: boolean }
  | { type: 'rerun'; failedOnly: boolean }
  /** People or labels added to it or taken off. */
  | {
      type: 'details'
      field: 'reviewers' | 'assignees' | 'labels'
      add: string[]
      remove: string[]
    }
  | { type: 'base'; base: string }
  /** `null` takes it off its milestone. */
  | { type: 'milestone'; milestone: string | null }

/** Window → engine. */
export type PrClientMessage =
  /** `fresh`: past the server's short cache (after a change). */
  | { type: 'pr.read'; id: string; repo: string; number: number; fresh?: boolean }
  | { type: 'pr.act'; id: string; repo: string; number: number; action: PrAction }
  /** Its branch into the project folder `cwd`, while no chat works there. */
  | { type: 'pr.checkout'; id: string; cwd: string; repo: string; number: number }
  /** What can be picked for the repository's pull requests (Details' menus). */
  | { type: 'pr.options'; id: string; repo: string }

/** Engine → window. */
export type PrHostMessage =
  | { type: 'pr.state'; id: string; state?: PrState; error?: string }
  /**
   * `message`: what happened, in the server's words ("Pull request merged"). `branch`: the one
   * a folder is on after `pr.checkout`.
   */
  | {
      type: 'pr.done'
      id: string
      ok: boolean
      message?: string
      branch?: string
      error?: string
    }
  | { type: 'pr.choices'; id: string; options?: PrOptions; error?: string }

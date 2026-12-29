/**
 * Committing, pushing and opening a pull request from the right panel's Changes. The desktop
 * host reads git (`git.status`, `git.diff`) but writes nothing; these are answered by the
 * engine from TasteCode's server, which owns the git and gh command lines. Each names a
 * folder (`path`: the chat's or the project's, as Changes shows it) and, for a chat, the
 * chat (`inChat`: the window's id for it; not `chat`, which the window reads as "a message
 * about this chat").
 */

/** A pull request whose head is the folder's branch, as the Changes foot shows it. */
export type RepoPullRequest = {
  /** owner/name */
  repo: string
  number: number
  title: string
  url: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  /** Its checks folded into one word while it's open; '' when there are none. */
  checks: 'passing' | 'failing' | 'pending' | ''
  /** GitHub's review decision while it's open (`changes`: changes were asked for, `required`:
      a review is required and none approves it yet); absent when GitHub reports none. */
  review?: 'approved' | 'changes' | 'required'
  branch: string
  base?: string
}

/** What the folder's branch can do next. Absent fields: nothing to offer. */
export type RepoState = {
  headOid?: string
  /** The branch checked out; absent on a detached HEAD, before the first commit, or
      outside git. */
  branch?: string
  /** Commits its upstream doesn't have (`upstream` set), or a branch never pushed that can
      be published (`ahead` 0, no `upstream`): to `remote`, else to origin. */
  push?: { ahead: number; upstream?: string; remote?: string }
  /** The pushed, up-to-date branch can open a pull request into `base` (absent: the
      repository's default branch). */
  create?: { branch: string; base?: string }
  /** The folder's repository is a fork: its pull requests go to this one, into `base`. */
  into?: { repo: string; base?: string }
  /** The branch's pull request, open or not. */
  pr?: RepoPullRequest
  /** Why GitHub couldn't be asked about it: gh isn't installed or isn't signed in, the
      remote isn't on GitHub, or the lookup failed. */
  github?: 'no-gh' | 'signed-out' | 'no-github' | 'failed'
  /** The branch origin's HEAD names (the repository's default branch), when git knows it. */
  defaultBranch?: string
}

/** Window → engine. */
/** Hunks of a changed file that stay out of a commit, by the ids of the chat's review. */
export type LeftOutHunks = { path: string; hunks: string[] }

export type RepoClientMessage =
  /** What the folder's branch can do next (push, a pull request). `fresh`: ask GitHub again
      rather than take the server's last answer. Answered by `repo.state`. */
  | { type: 'repo.read'; id: string; path: string; inChat?: string; fresh?: boolean }
  /** A commit message drafted from the folder's changes by the background model, or from
      those of `files` only, less the hunks `without` names. Answered by `repo.drafted`. */
  | {
      type: 'repo.draft'
      id: string
      path: string
      inChat?: string
      files?: string[]
      without?: LeftOutHunks[]
    }
  /** Commits every change Changes shows, new files included, or `files` only (by the names
      Changes has them, a renamed one by both), less the hunks `without` names. Answered by
      `repo.committed`. */
  | {
      type: 'repo.commit'
      id: string
      path: string
      inChat?: string
      message: string
      files?: string[]
      without?: LeftOutHunks[]
    }
  /** Takes back the commit made last, while it is on no remote: its changes are uncommitted
      again. Answered by `repo.undone`. */
  | { type: 'repo.undo'; id: string; path: string; inChat?: string; commit: string }
  /** Starts a new branch where the folder is and switches to it, its uncommitted changes
      kept. Answered by `repo.branched`. */
  | { type: 'repo.branch'; id: string; path: string; inChat?: string; branch: string }
  /** Pushes the branch (publishes it on its first push). Never forces. Answered by
      `repo.pushed`. */
  | {
      type: 'repo.push'
      expectedCheckout?: { branch: string; headOid: string }
      id: string
      path: string
      inChat?: string
    }
  /** Stops the commit or the push that runs in the folder. Not answered itself: what it
      stops answers, with an error. */
  | { type: 'repo.stop'; path: string; inChat?: string }
  /** Opens a pull request from the pushed branch. `repo`: where the form said it goes when that
      isn't the folder's own repository (`into`); it is never opened anywhere else. Answered by
      `repo.opened`. */
  | {
      type: 'repo.pr'
      id: string
      path: string
      inChat?: string
      title: string
      body: string
      draft: boolean
      base?: string
      repo?: string
    }

/** Engine → window. `error`: what didn't happen, in words to show. */
export type RepoHostMessage =
  | { type: 'repo.state'; id: string; state: RepoState; error?: string }
  | { type: 'repo.drafted'; id: string; message?: string; error?: string }
  | { type: 'repo.committed'; id: string; commit?: string; branch?: string; error?: string }
  | { type: 'repo.undone'; id: string; error?: string }
  | { type: 'repo.branched'; id: string; branch?: string; error?: string }
  | { type: 'repo.pushed'; id: string; branch?: string; remote?: string; error?: string }
  | {
      type: 'repo.opened'
      id: string
      pr?: { repo: string; number: number; url: string }
      error?: string
    }

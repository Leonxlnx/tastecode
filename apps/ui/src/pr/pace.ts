/**
 * How soon an open pull request's page reads it again on its own. GitHub works things out after
 * it has answered (whether it conflicts, what its checks come to) and tells nobody, so the page
 * looks again: at once a few times where an answer is seconds away, every twenty seconds while
 * checks run, rarely while nothing moves, less and less while GitHub doesn't answer, and never
 * once it is merged or closed and still. `useReadAgain` keeps it still while the window is
 * hidden. An hour with checks running is 180 reads of the 5000 GitHub allows.
 */
import type { PullRequest, PullRequestDetail } from '@yolren/contracts'
import { checksOf } from './checks'
import { isOpen } from './known'

/** A look for something GitHub is about to have. */
export const SOON_MS = 5_000
/** How many of those: past them it takes as long as it takes. */
export const SOON_LOOKS = 3
export const RUNNING_MS = 20_000
export const STILL_MS = 2 * 60_000
const LONGEST_MS = 5 * 60_000
/** The list, while checks run on one of its pull requests (or GitHub didn't answer), and else. */
export const LIST_RUNNING_MS = 60_000
export const LIST_STILL_MS = 5 * 60_000

/** After so many failures in a row: GitHub may be down, or have had enough of us. */
export const retryIn = (failures: number) => Math.min(LONGEST_MS, RUNNING_MS * 2 ** (failures - 1))

/** What the page knows of the reads so far. */
export type Looked = {
  detail: PullRequestDetail | null
  /** Reads in a row that failed. */
  failures: number
  /** Reads since it was opened or changed from here. */
  looks: number
  /** Changed from here: GitHub is still working out what that did. */
  changed: boolean
}

export function lookAgainIn(state: PullRequest['state'], looked: Looked): number | null {
  const { detail, failures, looks, changed } = looked
  if (failures > 0) return retryIn(failures)
  if (!detail) return null
  const open = isOpen({ state })
  const unknown = open && detail.mergeable === 'unknown'
  if (looks <= SOON_LOOKS && (unknown || (open && changed))) return SOON_MS
  if (unknown || checksOf(detail)?.state === 'pending') return RUNNING_MS
  return open ? STILL_MS : null
}

/** How soon the list is read again on its own, while it is what shows. */
export const listAgainIn = (prs: readonly PullRequest[], failed: boolean) =>
  failed || prs.some((pr) => isOpen(pr) && pr.checks === 'pending')
    ? LIST_RUNNING_MS
    : LIST_STILL_MS

/**
 * How many pull requests need you: reviews asked of you, and your own whose checks failed. The
 * sidebar says it beside "Pull requests". It is what the page's list said when it was last read
 * (PullRequests.tsx): nothing here asks GitHub, and an old answer says nothing any more.
 */
import { useSyncExternalStore } from 'react'
import type { PullRequest } from '@yolren/contracts'

export const isOpen = (pr: PullRequest) => pr.state === 'open' || pr.state === 'draft'

/** A review is asked of you, and it is your turn: with changes asked for it is the author's. */
export const wantsReview = (pr: PullRequest) =>
  isOpen(pr) && pr.reviewing && pr.review !== 'changes'

/** Yours, and its checks failed. */
export const needsFix = (pr: PullRequest) => isOpen(pr) && !pr.reviewing && pr.checks === 'failing'

const KEY = 'yolren.prs.needs'
/** So long an answer is worth saying: a day later nobody knows. */
const GOOD_MS = 86_400_000

function kept(): number {
  try {
    const { count, at } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>
    return typeof count === 'number' && typeof at === 'number' && Date.now() - at < GOOD_MS
      ? count
      : 0
  } catch {
    return 0
  }
}

let needs: number | undefined
const listeners = new Set<() => void>()

/** The list was read: `prs` as the page shows them. */
export function tellNeeds(prs: readonly PullRequest[]) {
  const count = prs.filter((pr) => wantsReview(pr) || needsFix(pr)).length
  try {
    localStorage.setItem(KEY, JSON.stringify({ count, at: Date.now() }))
  } catch {}
  if (count === needs) return
  needs = count
  for (const listener of listeners) listener()
}

export const pullRequestNeeds = () => (needs ??= kept())

export const usePullRequestNeeds = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, pullRequestNeeds)

/**
 * What the pull requests' own pages have read, for the list. GitHub's search, which the list
 * comes from, is behind: one just opened isn't in it for seconds, one just merged is still
 * open. A page reads the pull request itself, so where the two differ the later one counts.
 */
import type { PullRequest } from '@yolren/contracts'

/** How long one of yours that the search doesn't have is still shown. */
const LATE_MS = 5 * 60_000
const LIMIT = 100

const read = new Map<string, { row: PullRequest; at: number }>()

export const isOpen = (pr: Pick<PullRequest, 'state'>) =>
  pr.state === 'open' || pr.state === 'draft'

/** The row as its page read it. Where it is opened here, and that a review is asked of you
    through a team, only the list knows. */
export const joined = (listed: PullRequest, own: PullRequest): PullRequest => ({
  ...own,
  mine: listed.mine || own.mine,
  reviewing: listed.reviewing,
  ...(listed.folder ? { folder: listed.folder } : {}),
})

export function remember(row: PullRequest) {
  read.delete(row.url)
  read.set(row.url, { row, at: Date.now() })
  if (read.size > LIMIT) read.delete(read.keys().next().value!)
}

/** Another account signed in: nothing known counts for it. */
export const forget = () => read.clear()

/** A list with what is known better. */
export function withKnown(prs: PullRequest[]): PullRequest[] {
  const listed = new Set(prs.map((pr) => pr.url))
  const missing = [...read.values()]
    .filter(
      ({ row, at }) => row.mine && isOpen(row) && !listed.has(row.url) && Date.now() - at < LATE_MS,
    )
    .map(({ row }) => row)
  return [
    ...missing,
    ...prs.map((pr) => {
      const own = read.get(pr.url)?.row
      return own && own.updated > pr.updated ? joined(pr, own) : pr
    }),
  ]
}

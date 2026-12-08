/**
 * Opens the Pull requests page on one pull request from anywhere (Changes, after opening
 * one), the way `settingsAsk.ts` opens Settings: the shell brings the page up, the page
 * opens the pull request. The ask is kept until the page has taken it, so it isn't lost
 * while the page is still loading.
 */
import type { PullRequest } from '@yolren/contracts'
import { useEffect, useSyncExternalStore } from 'react'
import type { PullRequests } from '../../connect'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** A pull request as the one asking knows it: enough to draw its row until GitHub's list
    has it (its search can be a little behind a pull request made a moment ago). */
export type AskedPullRequest = {
  repo: string
  number: number
  url: string
  title: string
  branch: string
  base?: string
  draft: boolean
  /** The folder it was opened from: a checkout of its repository. */
  folder?: string
}

type Ask = AskedPullRequest & { run: number }

let asked: Ask | null = null
let runs = 0
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function askPullRequest(pr: AskedPullRequest) {
  asked = { ...pr, run: ++runs }
  tell()
}

/** Hears every ask (the shell: to bring the page up); returns the way to stop. */
export function onPullRequestAsk(listener: () => void) {
  return subscribe(listener)
}

/** The page's side: `take` runs once per ask, when one is waiting or comes. */
export function useAskedPullRequest(take: (pr: AskedPullRequest) => void) {
  const now = useSyncExternalStore(subscribe, () => asked)
  useEffect(() => {
    if (!now) return
    asked = null
    take(now)
    // Once per ask; `take` is the page's own closure.
  }, [now])
}

/** The list with the asked pull request in it, and its row. GitHub's own row wins; until
    it has one, a row from what the asker knows (nothing made up: no counts, no checks). */
export function withAsked(
  list: PullRequests,
  pr: AskedPullRequest,
): { list: PullRequests; row: PullRequest | null } {
  if (list.state !== 'ok') return { list, row: null }
  const same = (one: PullRequest) =>
    one.url === pr.url ||
    (one.repo.toLowerCase() === pr.repo.toLowerCase() && one.number === pr.number)
  const there = list.prs.find(same)
  if (there) return { list, row: there }
  const row: PullRequest = {
    url: pr.url,
    number: pr.number,
    title: pr.title,
    repo: pr.repo,
    author: list.login ?? '',
    state: pr.draft ? 'draft' : 'open',
    updated: Date.now(),
    branch: pr.branch,
    base: pr.base ?? '',
    added: 0,
    removed: 0,
    review: '',
    checks: '',
    mine: true,
    reviewing: false,
    ...(pr.folder ? { folder: pr.folder } : {}),
  }
  return { list: { ...list, prs: [row, ...list.prs] }, row }
}

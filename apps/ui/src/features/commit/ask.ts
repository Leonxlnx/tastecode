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

/** A pull request as the one asking knows it. */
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

/** Waits between reads of the list for a pull request GitHub's search doesn't have yet:
    it indexes a new one within seconds. */
export const ASK_WAITS = [0, 2000, 4000, 8000]

/** The list, read until it has the asked pull request (or it can't be read, or the waits run
    out), and its row. Only GitHub's own row: none is made up, so its counts are real. */
export async function findAsked(
  read: () => Promise<PullRequests>,
  pr: AskedPullRequest,
  waits: readonly number[] = ASK_WAITS,
): Promise<{ list: PullRequests; row: PullRequest | null }> {
  const same = (one: PullRequest) =>
    one.url === pr.url ||
    (one.repo.toLowerCase() === pr.repo.toLowerCase() && one.number === pr.number)
  let list: PullRequests = { state: 'failed', prs: [] }
  for (const wait of waits) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    list = await read()
    if (list.state !== 'ok') return { list, row: null }
    const row = list.prs.find(same)
    if (row) return { list, row }
  }
  return { list, row: null }
}

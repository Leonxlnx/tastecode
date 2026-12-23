/**
 * Where the branch's pull request stands, for the foot of Changes (panel/Commit.tsx): its
 * checks (running, passed, or which failed), its review, and "Fix CI", which hands the chat's
 * agent the failed check and the end of its log as one plain message, so any agent can start
 * on it.
 *
 * Cheap by design. The pull request itself comes with the foot's own read (`repo.read`, which
 * the server answers from a one-minute cache it drops when a turn ends). That read comes again
 * on its own only while Changes is up and the window can be seen: every minute while checks
 * run, every five while the pull request is open, never once it's merged or closed. Which
 * check failed is asked of the desktop host (`prs.detail`) only while checks fail, at most
 * every five minutes; its log (`prs.log`) only when Fix CI is pressed. Nothing here is on the
 * chat's streaming path.
 */
import type { PullRequestCheck, RepoPullRequest } from '@yolren/contracts'
import { useEffect, useRef } from 'react'
import { host, request } from '../../host'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** How soon the pull request is read again on its own while checks run, and while not. */
export const CHECKS_RUNNING_MS = 60_000
export const OPEN_MS = 5 * 60_000
/** The longest the host is waited for: past it, the answer is that it didn't answer. */
const HOST_WAIT_MS = 60_000

export const STATUS_WORDS = {
  running: 'Checks running',
  passed: 'Checks passed',
  failing: 'Checks failing',
  failed: (names: string[]) =>
    names.length > 1 ? `${names[0]} and ${names.length - 1} more failed` : `${names[0]} failed`,
  review: { approved: 'Approved', changes: 'Changes asked', required: 'Review required' },
  fix: 'Fix CI',
  fixHint: 'Ask the agent to fix it',
  noAnswer: 'GitHub didn’t answer.',
} as const

const isOpen = (pr: RepoPullRequest | undefined) => pr?.state === 'open' || pr?.state === 'draft'

/** Its checks fail while it's open: which ones is worth asking. */
export const failingChecks = (pr: RepoPullRequest) => isOpen(pr) && pr.checks === 'failing'

/** How long until the pull request is read again on its own; null: not again. */
export function readAgainIn(pr: RepoPullRequest | undefined): number | null {
  if (!isOpen(pr)) return null
  return pr?.checks === 'pending' ? CHECKS_RUNNING_MS : OPEN_MS
}

/**
 * Reads again after `wait` (null: never), counted from the last read (`read`: a new count
 * starts the wait over, whatever asked for that read or answered it), and only while the window
 * can be seen: hidden, the wait stands still; shown again past it, it reads at once.
 */
export function useReadAgain(wait: number | null, read: number, again: () => void): void {
  const latest = useRef(again)
  useEffect(() => {
    latest.current = again
  })
  useEffect(() => {
    if (wait === null) return
    const due = Date.now() + wait
    let timer: ReturnType<typeof setTimeout> | undefined
    const fire = () => latest.current()
    const arm = () => {
      clearTimeout(timer)
      timer = undefined
      if (document.visibilityState !== 'visible') return
      const left = due - Date.now()
      if (left <= 0) fire()
      else timer = setTimeout(fire, left)
    }
    arm()
    document.addEventListener('visibilitychange', arm)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', arm)
    }
  }, [wait, read])
}

/** What the line says: the checks (and which failed), and the review. */
export function statusOf(
  pr: RepoPullRequest | undefined,
  failing: readonly PullRequestCheck[],
): {
  checks?: { state: 'failing' | 'pending' | 'passing'; words: string }
  review?: { state: NonNullable<RepoPullRequest['review']>; words: string }
} {
  if (!pr || !isOpen(pr)) return {}
  const names = failing.map((check) => check.name)
  const checks =
    pr.checks === 'failing'
      ? {
          state: 'failing' as const,
          words: names.length ? STATUS_WORDS.failed(names) : STATUS_WORDS.failing,
        }
      : pr.checks === 'pending'
        ? { state: 'pending' as const, words: STATUS_WORDS.running }
        : pr.checks === 'passing'
          ? { state: 'passing' as const, words: STATUS_WORDS.passed }
          : undefined
  const review = pr.review ? { state: pr.review, words: STATUS_WORDS.review[pr.review] } : undefined
  return { ...(checks ? { checks } : {}), ...(review ? { review } : {}) }
}

/** A fence the text can't close early: longer than any run of backticks in it. */
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}\n${text}\n${fence}`
}

const quoted = (check: PullRequestCheck) =>
  check.workflow && check.workflow !== check.name
    ? `"${check.name}" (${check.workflow})`
    : `"${check.name}"`

/**
 * The one message Fix CI sends: which check failed on which pull request, the end of its log
 * (or why there's none), and what to do. Plain text, for any agent.
 */
export function fixMessage(
  pr: Pick<RepoPullRequest, 'number' | 'url'>,
  failing: readonly PullRequestCheck[],
  log: { text?: string; error?: string },
): string {
  const [first, ...others] = failing
  if (!first)
    return `The checks failed on pull request #${pr.number} (${pr.url}). Find out why, fix it on this branch, and push the fix so the checks run again.`
  const lines = [
    `The check ${quoted(first)} failed on pull request #${pr.number} (${pr.url}).`,
    ...(others.length ? [`Also failing: ${others.map(quoted).join(', ')}.`] : []),
    ...(first.url ? [`Its job: ${first.url}`] : []),
    '',
    ...(log.text
      ? ['The last lines of its log:', '', fenced(log.text)]
      : [`Its log couldn’t be read here${log.error ? `: ${log.error.replace(/\.$/, '')}` : ''}.`]),
    '',
    'Find the cause, fix it on this branch, and push the fix so the checks run again.',
  ]
  return lines.join('\n')
}

/** The host's answer, waited for at most `HOST_WAIT_MS`: a host that went away answers nothing. */
export function answered<T>(asking: Promise<T>, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), HOST_WAIT_MS)
    void asking.then((answer) => {
      clearTimeout(timer)
      resolve(answer)
    })
  })
}

/** The pull request's failed checks, as the desktop host reads them; none without a host. */
export async function readFailing(
  repo: string,
  number: number,
): Promise<{ checks: PullRequestCheck[]; error?: string }> {
  if (!host.available) return { checks: [] }
  const answer = await answered(
    request((id) => ({ type: 'prs.detail', id, repo, number }), 'prs.detail'),
    { type: 'prs.detail' as const, id: '', error: STATUS_WORDS.noAnswer },
  )
  if (!answer.detail) return { checks: [], error: answer.error ?? STATUS_WORDS.noAnswer }
  return { checks: answer.detail.checks.filter((check) => check.state === 'failing') }
}

/** The end of a failed check's log, as the desktop host reads it, or why there's none. */
export async function readCheckLog(url: string): Promise<{ text?: string; error?: string }> {
  if (!host.available) return { error: STATUS_WORDS.noAnswer }
  const { text, error } = await answered(
    request((id) => ({ type: 'prs.log', id, url }), 'prs.log'),
    { type: 'prs.log' as const, id: '', error: STATUS_WORDS.noAnswer },
  )
  return text ? { text } : { error: error ?? STATUS_WORDS.noAnswer }
}

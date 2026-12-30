/**
 * Who is signed in to GitHub, as its own tool says it. What it said last stays here while the
 * window lives, so that the page shows it at once and keeps it while it asks again: a read takes
 * the tool a second or two, and blanking the page for each of them made every press jump.
 *
 * One question is under way at a time. An answer names no question, so one asked before an account
 * changed must be in before the next is sent, or it would pass for the newer one's.
 */
import { useSyncExternalStore } from 'react'
import type { GitHubStatus } from '@yolren/contracts'
import { githubStatus } from '../connect'

// Holds the window's state: a hot update would start it over empty. Reload instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** After this it is said that it takes long, and after that that no answer came: the host gives the
    tool up to 30 seconds itself. */
export const SLOW_MS = 6_000
export const LATE_MS = 40_000

export type GitHubRead = {
  /** The last answer; null before the first. One that failed never replaces who was known. */
  status: GitHubStatus | null
  reading: boolean
  /** It has been reading for a while. */
  slow: boolean
  /** Why the last read brought nothing; empty when it did. */
  problem: string
}

const NO_ANSWER = 'GitHub didn’t answer.'

let state: GitHubRead = { status: null, reading: false, slow: false, problem: '' }
const listeners = new Set<() => void>()
function set(patch: Partial<GitHubRead>) {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

/** The accounts where they stood: the tool names the one in use first, and a switch would have
    swapped the rows under the pointer. */
function inPlace(status: GitHubStatus, was: GitHubStatus | null): GitHubStatus {
  if (!was) return status
  const at = (login: string) => {
    const index = was.accounts.findIndex((one) => one.login === login)
    return index < 0 ? was.accounts.length : index
  }
  return { ...status, accounts: status.accounts.toSorted((a, b) => at(a.login) - at(b.login)) }
}

function heard(status: GitHubStatus) {
  const failed = status.state === 'failed'
  const keeps = failed && (state.status?.accounts.length ?? 0) > 0
  set({
    status: keeps ? state.status : inPlace(status, state.status),
    problem: failed ? status.error || NO_ANSWER : '',
  })
}

let asking: { of: number; done: Promise<void> } | null = null

function ask(of: number): Promise<void> {
  set({ reading: true, slow: false })
  const slow = setTimeout(() => set({ slow: true }), SLOW_MS)
  let late: ReturnType<typeof setTimeout> | undefined
  const one = { of, done: Promise.resolve() }
  asking = one
  const over = () => {
    clearTimeout(slow)
    clearTimeout(late)
    if (asking !== one) return
    asking = null
    set({ reading: false, slow: false })
  }
  one.done = Promise.race([
    githubStatus().then(
      // In time or not, it is the truth as long as nothing newer is being asked.
      (status) => {
        if (asking === one || asking === null) heard(status)
      },
      () => {
        if (asking === one) set({ problem: NO_ANSWER })
      },
    ),
    new Promise<void>((resolve) => {
      late = setTimeout(() => {
        if (asking === one) set({ problem: NO_ANSWER })
        resolve()
      }, LATE_MS)
    }),
  ]).then(over)
  return one.done
}

/** Reads it again. `of` counts the changes of the account: a read already under way for the same one
    is waited for, one from before the last change is not taken for an answer. */
export async function readGitHub(of: number): Promise<void> {
  while (asking) {
    const one = asking
    await one.done
    if (one.of >= of) return
  }
  await ask(of)
}

export function useGitHubStatus(): GitHubRead {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => state,
  )
}

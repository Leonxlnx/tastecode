/**
 * The groups of parallel runs the window shows (the right panel's Runs): read from the
 * server's `runGroups.list` for one folder, read again every two seconds while a run of
 * them still works and the pane is up, and replaced at once by what Start, Stop and Keep
 * answer. A Start, Stop or Keep that failed may have changed the group before it did, so the
 * groups are read again then. One copy per window, so the chat box and the pane see the same.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ParallelFolder, ParallelGroup, ParallelRunState } from '@yolren/contracts'
import { request } from '../../host'

/** How often a pane that is up reads the groups again while a run still works. */
export const POLL_MS = 2_000

type State = { cwd: string | null; groups: readonly ParallelGroup[]; error?: string }

let state: State = { cwd: null, groups: [] }
const listeners = new Set<() => void>()

function set(next: State) {
  state = next
  for (const listener of listeners) listener()
}

/** What the window knows now. */
export const shownGroups = (): State => state

const BUSY: ReadonlySet<ParallelRunState> = new Set(['starting', 'working', 'needs_you'])

export const runBusy = (state: ParallelRunState) => BUSY.has(state)
export const groupBusy = (group: ParallelGroup) => group.runs.some((run) => runBusy(run.state))

/** Read the folder's groups now. A read that failed leaves the groups it already knows. */
export async function readGroups(cwd: string): Promise<void> {
  const answer = await request((id) => ({ type: 'parallel.list', id, cwd }), 'parallel.groups')
  if (answer.error) set({ cwd, groups: state.cwd === cwd ? state.groups : [], error: answer.error })
  else set({ cwd, groups: answer.groups })
}

/** Read again after a request that failed, unless another folder is shown by now. */
export function readAfterFailure(cwd: string | null = state.cwd): void {
  if (cwd !== null && (state.cwd === null || state.cwd === cwd)) void readGroups(cwd)
}

/** Put one group the server just answered with in place (or first, when it is new). */
export function putGroup(group: ParallelGroup): void {
  if (state.cwd !== null && state.cwd !== group.cwd) return
  const at = state.groups.findIndex((one) => one.id === group.id)
  const groups =
    at < 0
      ? [group, ...state.groups]
      : state.groups.map((one, index) => (index === at ? group : one))
  set({ cwd: group.cwd, groups })
}

/** Stop every run of the group that still works. Resolves to an error to show, if any. */
export async function stopGroup(group: string): Promise<string | undefined> {
  const answer = await request((id) => ({ type: 'parallel.stop', id, group }), 'parallel.stopped')
  if (answer.group) putGroup(answer.group)
  else readAfterFailure()
  return answer.error
}

/** Keep one run. Resolves to an error to show, if any. */
export async function keepRun(
  group: string,
  chat: string,
  into?: ParallelFolder,
): Promise<string | undefined> {
  const answer = await request(
    (id) => ({ type: 'parallel.keep', id, group, chat, ...(into ? { into } : {}) }),
    'parallel.kept',
  )
  if (answer.group) putGroup(answer.group)
  else readAfterFailure()
  return answer.error
}

/** The folder's groups, newest first; read when `cwd` changes and polled while one works. */
export function useRunGroups(cwd: string | null, active: boolean): State {
  const shown = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => state,
  )
  // A read that failed is tried again too, or the pane would stay on what it last knew.
  const busy = shown.cwd === cwd && (!!shown.error || shown.groups.some(groupBusy))
  useEffect(() => {
    if (!cwd || !active) return
    void readGroups(cwd)
  }, [cwd, active])
  useEffect(() => {
    if (!cwd || !active || !busy) return
    const timer = window.setInterval(() => void readGroups(cwd), POLL_MS)
    return () => clearInterval(timer)
  }, [cwd, active, busy])
  return shown.cwd === cwd ? shown : { cwd, groups: [] }
}

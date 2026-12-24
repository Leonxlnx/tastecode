/**
 * The groups of parallel runs the window shows (the right panel's Runs): read from the
 * server's `runGroups.list` for one folder, read again two seconds after the last answer
 * while a run of them still works or is being kept and the pane is up (only those groups), and
 * replaced at once by what Start, Stop and Keep answer. A Start, Stop or Keep that failed may
 * have changed the group before it did, so the groups are read again then. One copy per window,
 * so the chat box and the pane see the same.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ParallelFolder, ParallelGroup, ParallelRunState } from '@yolren/contracts'
import { host, request } from '../../host'

/** How long after an answer a pane that is up reads the groups again while a run still works. */
export const POLL_MS = 2_000

type State = {
  cwd: string | null
  groups: readonly ParallelGroup[]
  error?: string
  /** The folder was not read yet: whether it has groups is not known. */
  unread?: true
}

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
/** Something about the group changes by itself: a run works, or one is being kept. */
const groupMoves = (group: ParallelGroup) => group.keeping === true || groupBusy(group)

/** The folder read last; the late answer for another one must not take its place. */
let reading: string | null = null

/**
 * Read the folder's groups now; with `only`, those and whichever work, and the others stay as
 * they are known. A read that failed leaves the groups it already knows.
 */
export async function readGroups(cwd: string, only?: string[]): Promise<void> {
  reading = cwd
  const answer = await request(
    (id) => ({ type: 'parallel.list', id, cwd, ...(only ? { groups: only } : {}) }),
    'parallel.groups',
  )
  if (reading !== cwd) return
  const known = state.cwd === cwd ? state.groups : []
  if (answer.error) return set({ cwd, groups: known, error: answer.error })
  if (!only) return set({ cwd, groups: answer.groups })
  const read = new Map(answer.groups.map((group) => [group.id, group]))
  const added = answer.groups.filter((group) => !known.some((one) => one.id === group.id))
  set({ cwd, groups: [...added, ...known.map((group) => read.get(group.id) ?? group)] })
}

/** Wait for the runs: the groups that moved when last read, or all after a failed read. */
const readWorking = (cwd: string) =>
  readGroups(
    cwd,
    state.cwd === cwd && !state.error
      ? state.groups.filter(groupMoves).map((group) => group.id)
      : undefined,
  )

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
  const busy = shown.cwd === cwd && (!!shown.error || shown.groups.some(groupMoves))
  useEffect(() => {
    if (!cwd || !active) return
    void readGroups(cwd)
    if (typeof host.on !== 'function') return
    const seen = new Map<string, string>()
    return host.on((message) => {
      if (message.type !== 'chat.list' || state.cwd !== cwd || state.groups.length === 0) return
      const byId = new Map(
        message.chats.map((chat) => [chat.id, `${chat.state}:${chat.stopped ? 1 : 0}`]),
      )
      const changed: string[] = []
      for (const group of state.groups) {
        const ids = [
          ...(group.source ? [group.source] : []),
          ...group.runs.flatMap((run) => (run.chat ? [run.chat] : [])),
        ]
        let dirty = false
        for (const id of ids) {
          const next = byId.get(id) ?? 'gone'
          const prev = seen.get(id)
          seen.set(id, next)
          if (prev !== undefined && prev !== next) dirty = true
        }
        if (dirty) changed.push(group.id)
      }
      if (changed.length > 0) void readGroups(cwd, changed)
    })
  }, [cwd, active])
  useEffect(() => {
    if (!cwd || !active || !busy) return
    let timer: number | undefined
    const wait = () => {
      timer = window.setTimeout(() => {
        void readWorking(cwd).then(() => {
          if (timer !== undefined) wait()
        })
      }, POLL_MS)
    }
    wait()
    return () => {
      clearTimeout(timer)
      timer = undefined
    }
  }, [cwd, active, busy])
  return shown.cwd === cwd ? shown : { cwd, groups: [], ...(cwd ? { unread: true } : {}) }
}

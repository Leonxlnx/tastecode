/**
 * Background tasks, shared: the Tasks tool lists them, and the panel's launcher and + menu
 * count the ones running. In the app they are the work agents left running after a turn (a
 * local server, a watcher), as TasteCode's server reports it (`tasks.list`); Stop asks the
 * agent to end one. The server reports no output or exit code for them: one that ends leaves
 * the list as finished, or stopped when Stop ended it. Only the designer's demo (a plain
 * browser with no server) shows the examples, two of which keep printing for as long as
 * anything is watching.
 */
import { useSyncExternalStore } from 'react'
import type { BackgroundTaskRow } from '@yolren/contracts'
import { host } from './host'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type Status = 'running' | 'done' | 'failed' | 'stopped'

export type Task = {
  id: string
  /** A live task's chat and its agent's own id for it: what a Stop names. Never read back
      out of `id`. */
  live?: { threadId: string; taskId: string }
  command: string
  from: string
  started: number
  ended?: number
  status: Status
  /** Stop was pressed and it still runs. */
  stopping?: boolean
  /** Why the last Stop did nothing, in the server's or the agent's words. */
  problem?: string
  code?: number
  output: string[]
  feed?: string[]
}

const S = 1000
const M = 60 * S
const LOADED = Date.now()
const KEEP_LINES = 200

const clock = () =>
  new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })

const EXAMPLES: Task[] = [
  {
    id: 'dev',
    command: 'pnpm dev',
    from: 'Wire agent sessions to the host',
    started: LOADED - 14 * M - 3 * S,
    status: 'running',
    output: [
      '> yolren@0.1.0 dev',
      '  VITE v8.4.0  ready in 412 ms',
      '  ➜  Local:   http://localhost:5199/',
      '[desktop] electron started',
    ],
    feed: [
      '[vite] hmr update /src/RightPanel.tsx',
      '[vite] hmr update /src/styles/panel.css',
      '[desktop] rebuilt host.cjs in 38ms, relaunching',
      '[vite] page reload index.html',
    ],
  },
  {
    id: 'vitest',
    command: 'pnpm vitest --watch host',
    from: 'Batch terminal output in the host',
    started: LOADED - 6 * M - 41 * S,
    status: 'running',
    output: [
      ' DEV  v3.2.4 ~/code/yolren',
      ' ✓ host/flush.test.ts (6 tests) 41ms',
      ' Test Files  1 passed (1)',
      ' Waiting for file changes...',
    ],
    feed: [
      ' RERUN  host/index.ts',
      ' ✓ host/flush.test.ts (6 tests) 38ms',
      ' ✓ host/pty.test.ts (4 tests) 112ms',
      ' Test Files  2 passed (2)',
    ],
  },
  {
    id: 'build',
    command: 'pnpm build',
    from: 'Sign and notarize the macOS build',
    started: LOADED - 3 * M - 48 * S,
    ended: LOADED - 3 * M,
    status: 'done',
    code: 0,
    output: [
      'vite v8.4.0 building for production...',
      '✓ 214 modules transformed.',
      'dist/renderer/index.html  0.62 kB',
      '✓ built in 3.81s',
      'desktop bundles written to apps/desktop/dist',
    ],
  },
  {
    id: 'xctest',
    command: 'xcodebuild test -scheme Mobile',
    from: 'Pair a phone with a QR code',
    started: LOADED - 53 * M - 12 * S,
    ended: LOADED - 52 * M,
    status: 'failed',
    code: 65,
    output: [
      "Test Suite 'PairingTests' started",
      '✗ testExpiredCodeIsRejected (0.214 seconds)',
      'XCTAssertEqual failed: ("valid") is not equal to ("expired")',
      '** TEST FAILED **',
    ],
  },
]

let tasks = host.demo ? EXAMPLES : []
/** The list came at least once: until then nobody knows whether something runs. */
let heard = host.demo
const listeners = new Set<() => void>()
let feeds: number[] = []
let watching = false

/** One key for a chat's task. Each half is escaped, so no character of a chat id or a task id
    (a `:` or a `/` included) can make two different pairs read the same. */
export const keyOf = (threadId: string, id: string) =>
  `${encodeURIComponent(threadId)}/${encodeURIComponent(id)}`

/**
 * What an agent calls its task, as one plain line: control characters, line breaks and the
 * characters that turn the reading direction become spaces, and runs of spaces one. The text
 * is the agent's, so a row must not be able to look like another command by them.
 */
export const oneLine = (text: string) =>
  text
    .replace(/[\p{Cc}\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** The longest a task's line is drawn; the row's hint carries all of it. */
export const SHOWN_MAX = 200
export const shownLine = (line: string) =>
  line.length > SHOWN_MAX ? `${line.slice(0, SHOWN_MAX - 1)}…` : line

/** The server's list now: new ones join running, gone ones end (stopped when Stop ended them). */
export function heardTasks(live: readonly BackgroundTaskRow[], now = Date.now()) {
  const byKey = new Map(live.map((row) => [keyOf(row.threadId, row.id), row]))
  const kept = tasks.map((task): Task => {
    if (task.status !== 'running' || byKey.has(task.id)) return task
    const { stopping, problem: _problem, ...ended } = task
    return { ...ended, status: stopping ? 'stopped' : 'done', ended: now }
  })
  const known = new Set(kept.map((task) => task.id))
  const added = live
    .filter((row) => !known.has(keyOf(row.threadId, row.id)))
    .map((row): Task => ({
      id: keyOf(row.threadId, row.id),
      live: { threadId: row.threadId, taskId: row.id },
      command: oneLine(row.description),
      from: row.chat,
      started: row.startedAt,
      status: 'running',
      output: [],
    }))
  // A chat renamed: its running tasks say so.
  const named = kept.map((task) => {
    const row = byKey.get(task.id)
    return row && task.status === 'running' && task.from !== row.chat
      ? { ...task, from: row.chat }
      : task
  })
  heard = true
  set([...named, ...added])
}

function watchLive() {
  if (host.demo || watching) return
  watching = true
  host.on((message) => {
    if (message.type === 'tasks.list') heardTasks(message.tasks)
    else if (message.type === 'tasks.stopFailed')
      change(keyOf(message.threadId, message.taskId), {
        stopping: false,
        problem: message.error,
      })
  })
  host.send({ type: 'tasks.watch' })
}

function set(next: Task[]) {
  tasks = next
  for (const listener of listeners) listener()
}

const change = (id: string, to: Partial<Task>) =>
  set(
    tasks.map((task) => (task.id === id && task.status === 'running' ? { ...task, ...to } : task)),
  )

function startFeeds() {
  if (!host.demo) return
  feeds = EXAMPLES.filter((example) => example.feed).map((example, n) => {
    let next = 0
    return window.setInterval(
      () =>
        set(
          tasks.map((task) => {
            if (task.id !== example.id || task.status !== 'running' || !task.feed) return task
            const line = `${clock()} ${task.feed[next++ % task.feed.length]}`
            return { ...task, output: [...task.output, line].slice(-KEEP_LINES) }
          }),
        ),
      2600 + n * 1700,
    )
  })
}

function subscribe(listener: () => void) {
  watchLive()
  listeners.add(listener)
  if (listeners.size === 1) startFeeds()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      feeds.forEach(clearInterval)
      feeds = []
    }
  }
}

export const useTasks = () => useSyncExternalStore(subscribe, () => tasks)
export const useTasksHeard = () => useSyncExternalStore(subscribe, () => heard)

export const runningCount = (all: Task[]) => all.filter((task) => task.status === 'running').length

export function stopTask(id: string) {
  if (!host.demo) {
    // The agent ends it; the server's next list takes it off as stopped.
    const task = tasks.find((one) => one.id === id && one.status === 'running')
    if (!task?.live) return
    change(id, { stopping: true, problem: undefined })
    host.send({ type: 'tasks.stop', ...task.live })
    return
  }
  set(
    tasks.map((task) =>
      task.id === id
        ? { ...task, status: 'stopped', ended: Date.now(), output: [...task.output, '^C'] }
        : task,
    ),
  )
}

export function clearFinished() {
  set(tasks.filter((task) => task.status === 'running'))
}

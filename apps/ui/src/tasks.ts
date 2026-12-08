/**
 * Background tasks, shared: the Tasks tool lists them, and the panel's launcher and + menu
 * count the ones running. TasteCode's server reports no background tasks yet, so in the app
 * the list is empty. Only the designer's demo (a plain browser with no server) shows the
 * examples, two of which keep printing for as long as anything is watching.
 */
import { useSyncExternalStore } from 'react'
import { host } from './host'

// Holds the window's state (and its line to the host): swapped in place by the dev
// server's hot update it would start over empty, so the chats and what's open in them
// vanished until a reload. A change here reloads the page instead (the host keeps it all).
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type Status = 'running' | 'done' | 'failed' | 'stopped'

export type Task = {
  id: string
  command: string
  /** The chat that started it. */
  from: string
  started: number
  ended?: number
  status: Status
  code?: number
  output: string[]
  /** Lines it keeps printing, round and round (examples only). */
  feed?: string[]
}

const S = 1000
const M = 60 * S
const LOADED = Date.now()
/** Lines of output kept per task. */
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
const listeners = new Set<() => void>()
let feeds: number[] = []

function set(next: Task[]) {
  tasks = next
  for (const listener of listeners) listener()
}

/** The examples that keep printing, each at its own pace. */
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

export const runningCount = (all: Task[]) => all.filter((task) => task.status === 'running').length

export function stopTask(id: string) {
  set(
    tasks.map((task) =>
      task.id === id
        ? { ...task, status: 'stopped', ended: Date.now(), output: [...task.output, '^C'] }
        : task,
    ),
  )
}

/** Takes away everything that's no longer running. */
export function clearFinished() {
  set(tasks.filter((task) => task.status === 'running'))
}

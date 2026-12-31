/**
 * What agents left running, shared: the Tasks tab lists it, and the panel's launcher and + menu count
 * the ones running. In the app they are the work agents left running after a turn (a local
 * server, a watcher), as TasteCode's server reports it (`tasks.list`), and the commands the open
 * chat's turn runs for a while already (taskSteps.ts). Stop asks the agent to end one it left
 * running. How a task ended the server says, with its exit code and last lines, where the agent
 * told; what it prints meanwhile is read, once a second, from the step of its chat, where that is
 * here. Of an end nobody spoke of the list says only that. What ended is kept (`yolren.tasks`),
 * so the list still says tomorrow what ran today. Only the designer's demo (a plain browser with
 * no server) shows the examples, two of which keep printing for as long as anything is watching.
 */
import { useSyncExternalStore } from 'react'
import type { BackgroundTaskRow, ChatItem, EndedTaskRow } from '@yolren/contracts'
import { chatNow, currentChat, openChat, readAhead } from './chat/store'
import { host } from './host'
import { commandOf, cutOff, lastLines, runningCommands, stepOf, type Step } from './taskSteps'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** `ended`: it is over, and nobody said how it went. Never shown as one that went well. */
export type Status = 'running' | 'done' | 'failed' | 'stopped' | 'ended'
const STATUSES: readonly Status[] = ['running', 'done', 'failed', 'stopped', 'ended']

export type Task = {
  id: string
  /** The chat it belongs to. None: an example. */
  chat?: string
  /** A live task's chat and its agent's own id for it: what a Stop names. Never read back
      out of `id`. None: a command of the turn itself, which ends with that. */
  live?: { threadId: string; taskId: string }
  /** The row of the step of the chat it is, or that started it. */
  step?: string
  /** Its step is the task itself, not just the one that left it running. */
  own?: boolean
  /** What it is, where its agent said. */
  kind?: NonNullable<BackgroundTaskRow['kind']>
  /** The row of the chat its agent says started it: a workflow has one of its own there. */
  item?: string
  command: string
  /** The command, where `command` is the agent's words for it. */
  runs?: string
  from: string
  started: number
  ended?: number
  status: Status
  /** Stop was pressed and it still runs. */
  stopping?: boolean
  /** Why the last Stop did nothing, in the server's or the agent's words. */
  problem?: string
  /** Its row was opened, and what it printed is being read from its chat. */
  reading?: boolean
  /** It ended while the app was closed: `ended` is when it was last seen. */
  unseen?: boolean
  code?: number
  /** Why it failed, in one line of what it printed. */
  why?: string
  output: string[]
  feed?: string[]
}

const S = 1000
const M = 60 * S
const LOADED = Date.now()
const KEEP_LINES = 200
/** Of the ones that ended, the newest are kept. */
const KEEP_ENDED = 200
const KEPT = 'yolren.tasks'

const clock = () =>
  new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })

const EXAMPLES: Task[] = [
  {
    id: 'dev',
    kind: 'command',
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
    kind: 'command',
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
    kind: 'command',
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
    kind: 'command',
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

type Kept = { at: number; tasks: Task[] }

/** What was kept as the app closed: `at` is when. */
function readKept(): Kept {
  if (host.demo) return { at: 0, tasks: [] }
  try {
    const saved = JSON.parse(localStorage.getItem(KEPT) ?? 'null') as Kept | null
    if (!saved || typeof saved.at !== 'number' || !Array.isArray(saved.tasks)) throw 0
    return {
      at: saved.at,
      tasks: saved.tasks.flatMap((task): Task[] =>
        task &&
        typeof task.id === 'string' &&
        typeof task.command === 'string' &&
        STATUSES.includes(task.status) &&
        task.started > 0
          ? [{ ...task, from: String(task.from ?? ''), output: [] }]
          : [],
      ),
    }
  } catch {
    return { at: 0, tasks: [] }
  }
}

const kept = readKept()
const running = (task: Task) => task.status === 'running'
let tasks = host.demo ? EXAMPLES : kept.tasks.filter((task) => !running(task))
/** What ran as the app closed: the server's first list says whether it still does. */
let left = kept.tasks.filter(running)
/** Commands of a turn that ran as the window went, in a chat that is at work: whether one still
    runs, or was cut off and its chat goes on without it, only its step says (`look`). */
let doubted: Task[] = []
/** The list came at least once: until then nobody knows whether something runs. */
let heard = host.demo
const listeners = new Set<() => void>()
let feeds: number[] = []
let watching = false

const withoutWords = ({
  output: _output,
  problem: _problem,
  reading: _reading,
  ...task
}: Task) => ({
  ...task,
  command: task.command.slice(0, 2_000),
  ...(task.runs ? { runs: task.runs.slice(0, 2_000) } : {}),
})

let keptAt = 0
function keep() {
  if (host.demo) return
  const at = (keptAt = Date.now())
  try {
    const all = [...left, ...doubted, ...tasks]
    localStorage.setItem(KEPT, JSON.stringify({ at, tasks: all.map(withoutWords) }))
  } catch {}
}

/** One key for a chat's task. Each half is escaped, so no character of a chat id or a task id
    (a `:` or a `/` included) can make two different pairs read the same. */
export const keyOf = (threadId: string, id: string) =>
  `${encodeURIComponent(threadId)}/${encodeURIComponent(id)}`

/**
 * What an agent calls its task, as one plain line: control characters, line breaks and the
 * characters that turn the reading direction become spaces, and runs of spaces one. The text
 * is the agent's, so a row must not be able to look like another command by them.
 */
export const oneLine = (text: string) => plain(text).replace(/\s+/g, ' ').trim()

/** The same with its lines kept: where one ends says which part of a script is what runs. */
const plain = (text: string) =>
  text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/(?!\n)[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .trim()

/** The longest a task's line is drawn; the row's hint carries all of it. */
export const SHOWN_MAX = 200
export const shownLine = (line: string) =>
  line.length > SHOWN_MAX ? `${line.slice(0, SHOWN_MAX - 1)}…` : line

/** How long ago a window can have been here for the turn it saw to be the one under way. */
const AWAY_MS = 2 * M
const atWork = (chat: string | undefined) => {
  const state = chat && chatNow(chat).summary?.state
  return state === 'running' || state === 'waiting'
}

/** Whether its step is the task itself: what that prints, and how it ended, is the task's. */
export const isStep = (task: Task) =>
  task.step !== undefined && (task.own ?? task.step === (task.live?.taskId ?? task.step))

/** An ended task by all that is known of its end: what was said before and no longer is, goes. */
function endedBy(task: Task, end: EndedTaskRow): Task {
  const { stopping, problem: _problem, unseen: _unseen, code, why, ...rest } = task
  const output = lastLines(end.output)
  const next = {
    ...rest,
    ended: Math.max(end.endedAt, task.started),
    ...(output.length ? { output } : {}),
  }
  if (end.how)
    return {
      ...next,
      status: end.how,
      ...(end.code === undefined ? {} : { code: end.code }),
      ...(end.why ? { why: end.why } : {}),
    }
  if (stopping || task.status === 'stopped') return { ...next, status: 'stopped' }
  // Its own step said how, for a task that is one.
  if (!running(task) && isStep(task))
    return { ...next, status: task.status, ...(code ? { code } : {}), ...(why ? { why } : {}) }
  return { ...next, status: 'ended', ...(end.code === undefined ? {} : { code: end.code }) }
}

/** One that ran as the app closed, and ended meanwhile. */
const endedAway = (task: Task): Task => ({
  ...task,
  status: 'ended',
  ended: Math.max(kept.at, task.started),
  unseen: true,
})

/** What is known by now of the `doubted` ones: a row for each, or it is looked for again. */
function settleDoubted(): Task[] {
  const known: Task[] = []
  doubted = doubted.filter((task) => {
    if (tasks.some((one) => one.id === task.id)) return false
    const { data } = chatNow(task.chat!)
    const step = data?.loaded ? findStep(task, data.items) : undefined
    if (!step && atWork(task.chat)) return true
    // One that ended by itself says how (`told`); one that was cut off ended with the app.
    known.push(step && !cutOff(data!.items, step) ? task : endedAway(task))
    return false
  })
  return known
}

/** What the list says a task is. The command goes with it where the agent has words of its own. */
function factsOf({ kind, item, command, description }: BackgroundTaskRow): Partial<Task> {
  const runs = command && plain(command)
  return {
    ...(kind ? { kind } : {}),
    ...(item ? { item } : {}),
    ...(runs && runs !== plain(description) ? { runs } : {}),
  }
}

/** The server's list now: new ones join running, gone ones end, as `ended` says they did. */
export function heardTasks(
  live: readonly BackgroundTaskRow[],
  now = Date.now(),
  ended: readonly EndedTaskRow[] = [],
) {
  const byKey = new Map(live.map((row) => [keyOf(row.threadId, row.id), row]))
  const ends = new Map(ended.map((row) => [keyOf(row.threadId, row.id), row]))
  // The first list: what ran as the app closed and isn't on it ended meanwhile.
  const before = left.flatMap((task): Task[] => {
    if (byKey.has(task.id)) return [task]
    // Of a command of a turn the list says nothing. Where its chat is still at work only the
    // window was away, or this is a second one: its step says whether it runs (`look`).
    if (!task.live && now - kept.at < AWAY_MS && atWork(task.chat)) {
      doubted.push(task)
      return []
    }
    // Ended while only the window was away, the server still says how, below.
    if (ends.has(task.id)) return [task]
    return [endedAway(task)]
  })
  left = []
  const known = [...before.filter((task) => !tasks.some((one) => one.id === task.id)), ...tasks]
  const next = known.map((task): Task => {
    const row = byKey.get(task.id)
    if (row) {
      byKey.delete(task.id)
      const { threadId, id: taskId } = row
      const facts = factsOf(row)
      // The chat was renamed: its running tasks say so. What one is can be told after its start.
      const said =
        task.kind === (facts.kind ?? task.kind) && task.item === (facts.item ?? task.item)
      if (running(task) && task.live && task.from === row.chat && said) return task
      // One that was thought over runs after all (a command its turn left running).
      const { ended: _ended, unseen: _unseen, code: _code, why: _why, ...still } = task
      return {
        ...still,
        ...facts,
        chat: threadId,
        live: { threadId, taskId },
        from: row.chat,
        started: Math.min(task.started, row.startedAt),
        status: 'running',
      }
    }
    // A command of the turn itself is not on the list: its step says when it ended (`look`).
    if (!task.live) return task
    const end = ends.get(task.id)
    // By the same name one may have ended before this one started.
    if (end && end.endedAt >= task.started) return endedBy(task, end)
    if (!running(task)) return task
    return endedBy(task, { threadId: task.live.threadId, id: task.live.taskId, endedAt: now })
  })
  const added = [...byKey].map(([id, row]): Task => ({
    id,
    chat: row.threadId,
    live: { threadId: row.threadId, taskId: row.id },
    command: plain(row.description),
    ...factsOf(row),
    from: row.chat,
    started: row.startedAt,
    status: 'running',
    output: [],
  }))
  heard = true
  set([...next, ...added])
  look(now)
}

/** How long a task may be out of sight before it counts as ended: as a turn ends, the server's
    word that a command goes on comes a moment later. */
const GRACE_MS = 3_000
/** How long after its end a task's step may still say how it went. */
const SETTLES_MS = 30_000
const seenAt = new Map<string, number>()

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.at(-1) === b.at(-1) && a.every((line, at) => line === b[at])

/** How far a chat was read for the step of a task that none of its steps named, so a long chat
    isn't read whole once a second. The last ones are read again: they may still print the name. */
const searched = new Map<string, { first: string | undefined; to: number }>()
const AGAIN = 50

function findStep(task: Task, items: readonly ChatItem[]): Step | undefined {
  const was = searched.get(task.id)
  const from = was && was.first === items[0]?.id && items.length >= was.to ? was.to : 0
  const step = stepOf(items, task.step ?? task.live?.taskId ?? '', from)
  if (step) searched.delete(task.id)
  else searched.set(task.id, { first: items[0]?.id, to: Math.max(0, items.length - AGAIN) })
  return step
}

/** A task as its step tells it now: what it printed, and how it ended. */
function told(task: Task, now: number): Task {
  if (!task.chat) return task
  const open = running(task)
  const settles = !open && now - (task.ended ?? 0) < SETTLES_MS
  if (!open && !settles && !task.reading) return task
  const { data } = chatNow(task.chat)
  const step = data?.loaded ? findStep(task, data.items) : undefined
  if (!step) {
    // Its step is further up than what is here of the chat.
    if (data?.loaded && task.reading) return { ...task, reading: false }
    // A command of a turn whose chat was let go: it ended with its turn.
    if (!open || task.live) return task
    const busy = atWork(task.chat)
    if (busy) seenAt.set(task.id, now)
    const last = seenAt.get(task.id) ?? task.started
    return busy || now - last < GRACE_MS ? task : { ...task, status: 'ended', ended: last }
  }
  // Its row can have begun as another step's, whose id it keeps (the script that started it).
  const named = task.live?.taskId ?? task.step
  const own = step.id === named || step.step === named
  let next = task
  const put = (to: Partial<Task>) => {
    next = { ...next, ...to }
  }
  if (task.reading) put({ reading: false })
  if (task.step !== step.id || (task.own ?? false) !== own) put({ step: step.id, own })
  const words = plain(commandOf(step))
  if (words && words !== task.command && !task.runs) {
    // The list's name for it is the command itself, cut to fit or on one line: the step has all.
    const same = oneLine(words).startsWith(oneLine(task.command).replace(/…$/, ''))
    put(same ? { command: words } : { runs: words })
  }
  // One that only says that it left a task running printed nothing of it.
  const output = own ? lastLines(step.output) : []
  if (output.length && !same(output, task.output)) put({ output })
  if (!own) return next
  if (step.state === 'running' && !task.live) {
    const busy = atWork(task.chat)
    if (busy || !seenAt.has(task.id)) seenAt.set(task.id, now)
    const last = seenAt.get(task.id)!
    return busy || now - last < GRACE_MS || !open ? next : { ...next, status: 'ended', ended: last }
  }
  const over = step.state === 'done' || step.state === 'failed' || step.state === 'denied'
  // The server's list has the last word on what an agent left running, and `ended while the app
  // was closed` is all there is to say of one a restart cut off.
  if (!over || (open && task.live) || task.unseen) return next
  const cut = cutOff(data!.items, step)
  if (task.status !== 'stopped' && step.state === 'failed' && !cut) {
    if (task.status !== 'failed') put({ status: 'failed' })
    if (step.exit !== undefined && step.exit !== task.code) put({ code: step.exit })
    const why = oneLine(step.why ?? '')
    if (why && why !== task.why) put({ why })
  } else if (open) {
    put({ status: cut || step.state === 'denied' ? 'stopped' : 'done' })
  }
  // The step of a task left running can also read as done because its turn ended: whether the
  // task went well, only the server says.
  if (open) put({ ended: step.ms === undefined ? now : task.started + step.ms })
  return next
}

/** Looks once at what the chats' steps say: the open chat's commands, and each task's output. */
export function look(now = Date.now()) {
  if (host.demo) return
  const here = currentChat()
  const { data, summary } = here ? chatNow(here) : {}
  const settled = doubted.length > 0 ? settleDoubted() : []
  let next = [...settled, ...tasks].map((task) => told(task, now))
  if (here && data?.loaded && summary?.state !== 'idle')
    for (const step of runningCommands(data.items, now)) {
      const id = keyOf(here, step.id)
      const was = next.find((task) => task.id === id)
      // Stopped, it is over, also where its step still takes a moment to say so.
      if (was && (running(was) || (was.status === 'stopped' && !was.unseen))) continue
      seenAt.set(id, now)
      if (was) next = next.filter((task) => task !== was)
      next.push({
        id,
        chat: here,
        step: step.id,
        kind: 'command',
        command: plain(commandOf(step)),
        from: summary?.title || 'A chat',
        started: step.at!,
        status: 'running',
        output: lastLines(step.output),
      })
    }
  // One its turn moved to the background while it ran has a name of its own there: it is one task.
  for (const [at, task] of next.entries()) {
    if (!running(task) || !task.live || !task.step || task.step === task.live.taskId) continue
    const before = next.find((one) => one.id === keyOf(task.chat!, task.step!) && !one.live)
    if (!before) continue
    next = next.with(at, { ...task, started: Math.min(task.started, before.started) })
    next = next.filter((one) => one !== before)
    break
  }
  if (next.length !== tasks.length || next.some((task, at) => task !== tasks[at])) set(next)
  // An app that is killed says no goodbye: when it was last here is known to the minute.
  if (now - keptAt > 60_000 && tasks.some(running)) keep()
}

/** An ended task's row was opened: what it printed, and its place there, are read from its chat,
    if that is there. */
export function wantOutput(id: string) {
  const task = tasks.find((one) => one.id === id)
  if (!task?.chat || host.demo || (task.output.length && task.step)) return
  const { data, summary } = chatNow(task.chat)
  if (!summary) return
  set(tasks.map((one) => (one.id === id ? { ...one, reading: true } : one)))
  if (data?.loaded) return look()
  if (summary.state === 'running') openChat(task.chat)
  else readAhead(task.chat)
}

function watchLive() {
  if (host.demo || watching) return
  watching = true
  host.on((message) => {
    if (message.type === 'tasks.list') heardTasks(message.tasks, Date.now(), message.ended)
    else if (message.type === 'tasks.stopFailed')
      change(keyOf(message.threadId, message.taskId), {
        stopping: false,
        problem: message.error,
      })
    else if (message.type === 'chat.deleted' && message.gone) {
      deleted.add(message.chat)
      set(tasks)
    }
  })
  host.send({ type: 'tasks.watch' })
  // When the app was last here: what still ran then ended about then.
  window.addEventListener('pagehide', keep)
}

/** It is looked at whether anything shows the list or not. */
let always = false

/** From the app's start on, so the list has no gaps for the time the panel was closed: it is what
    ran today, also of a turn that nobody looked in on. */
export function startTasks() {
  if (host.demo || always) return
  always = true
  watchLive()
  window.setInterval(look, S)
}

/** Chats that were deleted: what ended of theirs goes with them, and what still runs as it ends. */
const deleted = new Set<string>()

function set(next: Task[]) {
  if (deleted.size)
    next = next.filter(
      (task) => !task.chat || !deleted.has(task.chat) || (running(task) && task.live),
    )
  const ended = next.filter((task) => !running(task))
  if (ended.length > KEEP_ENDED) {
    const oldest = ended.sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0))[KEEP_ENDED - 1]!.ended ?? 0
    next = next.filter((task) => running(task) || (task.ended ?? 0) >= oldest)
  }
  // Kept when something starts or ends, not with each line that is printed.
  const changed =
    next.length !== tasks.length ||
    next.some(
      (task, at) =>
        task.id !== tasks[at]!.id ||
        task.status !== tasks[at]!.status ||
        (!running(task) && (task.code !== tasks[at]!.code || task.why !== tasks[at]!.why)),
    )
  tasks = next
  if (changed) keep()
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
  if (listeners.size === 1) {
    startFeeds()
    if (!host.demo && !always) feeds.push(window.setInterval(look, S))
  }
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

export const runningCount = (all: Task[]) => all.filter(running).length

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
  set(tasks.filter(running))
}

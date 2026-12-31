import type { Item } from '@harness/contracts'
import { liveProcesses, type LiveProcessInfo } from '@harness/proc/kill'

/** What a command starts and does not wait for is a moment old when its turn ends. */
const LOOK_MS = 3_000
const CHECK_MS = 5_000
/** `ps` tells a start to the second, and an agent tells of its command shortly after or before. */
const SLACK_MS = 1_500
/**
 * No work of their own: the console every program has on Windows, and a shell, which some agents
 * keep open from command to command. What a shell runs is a program under it and counts itself.
 */
const NO_WORK = /(?:^|\/)-?(?:conhost|(?:ba|z|da|fi|k)?sh|cmd|pwsh|powershell)(?:\.exe)?$/i

type Command = { command: string; from: number; to: number | undefined }
type Turn = { startedAt: number; commands: Map<string, Command> }
type Started = Pick<LiveProcessInfo, 'pid' | 'startedAtMs'>
type Row = { description: string; processes: Started[] }

type Deps = {
  /** The agent's own process. */
  pid: () => number | undefined
  /** A row came or went. `ended`: the ids of commands that ended by themselves or were stopped. */
  changed: (ended: readonly string[]) => void
  list?: () => Promise<LiveProcessInfo[] | undefined>
  alive?: (pid: number) => boolean
  end?: (pid: number) => void
}

/**
 * Commands an agent left running after its turn, such as a dev server. The protocol has no word
 * for them, so the app took the chat for idle, ended the agent two minutes later, and the server
 * with it. They are told from the agent's own processes: one that was started while a command of
 * the turn ran, and still runs once the turn is over. A tool server of the agent's own starts
 * with the session or a prompt, not with a command, and the agent's own programs (what a `.cmd`
 * shim or `npx` started) before the turn. What a tool server's `npx`, or a command that was left
 * running before, starts in the meantime is not this turn's either.
 */
export class LeftRunningCommands {
  readonly #deps: Required<Deps>
  #turn: Turn = { startedAt: 0, commands: new Map() }
  /** When the agent first answered: what it had started by then is the agent itself. */
  #readyAt = Infinity
  readonly #rows = new Map<string, Row>()
  #check: ReturnType<typeof setInterval> | undefined
  /** Counts the agent's processes, so an answer about one that is gone is not used. */
  #run = 0

  constructor(deps: Deps) {
    this.#deps = {
      list: liveProcesses,
      alive: isAlive,
      end: (pid) => process.kill(pid),
      ...deps,
    }
  }

  /** The agent answers now, and goes on to start what its session needs. */
  ready(): void {
    this.#readyAt = Date.now()
  }

  turnStarted(): void {
    this.#turn = { startedAt: Date.now(), commands: new Map() }
  }

  /** A command row of the running turn, as it starts, changes and ends. */
  note(item: Item): void {
    if (item.type !== 'command') return
    const known = this.#turn.commands.get(item.id)
    const command = item.command ?? item.text ?? known?.command
    if (!command) return
    const over = item.status !== 'started'
    this.#turn.commands.set(item.id, {
      command,
      from: known?.from ?? item.createdAt,
      to: over ? (known?.to ?? Date.now()) : undefined,
    })
  }

  turnEnded(): void {
    const turn = this.#turn
    if (turn.commands.size === 0) return
    const now = Date.now()
    for (const one of turn.commands.values()) one.to ??= now
    this.#turn = { startedAt: now, commands: new Map() }
    const run = this.#run
    setTimeout(() => {
      if (run === this.#run) void this.#find(turn, run).catch(() => undefined)
    }, LOOK_MS).unref()
  }

  rows(): { id: string; description: string; kind: 'command' }[] {
    return [...this.#rows].map(([id, { description }]) => ({ id, description, kind: 'command' }))
  }

  has(id: string): boolean {
    return this.#rows.has(id)
  }

  /** Ends one, with whatever it has started since. */
  async stop(id: string): Promise<void> {
    const row = this.#rows.get(id)
    if (!row) return
    const live = await this.#deps.list()
    // On a computer this busy nobody knows what runs: the row stays, to stop it with later.
    if (!live) throw new Error('This command could not be stopped just now. Try again.')
    // A number may have been given to another program since: only the same start is the same one.
    const roots = row.processes.filter(({ pid, startedAtMs }) =>
      live.some((one) => one.pid === pid && one.startedAtMs === startedAtMs),
    )
    const ends = new Set(roots.map(({ pid }) => pid))
    for (const { pid } of descendants(live, ends)) ends.add(pid)
    for (const pid of ends) {
      try {
        this.#deps.end(pid)
      } catch {
        // It ended first.
      }
    }
    if (this.#rows.delete(id)) this.#deps.changed([id])
  }

  /** The agent's process ends, and with it all it started. */
  clear(): void {
    this.#run += 1
    this.#readyAt = Infinity
    this.#turn.commands.clear()
    this.#rows.clear()
    clearInterval(this.#check)
    this.#check = undefined
  }

  async #find({ startedAt, commands }: Turn, run: number): Promise<void> {
    const agent = this.#deps.pid()
    if (agent === undefined) return
    const live = await this.#deps.list()
    if (!live || run !== this.#run) return
    let found = false
    const known = new Set(
      [...this.#rows.values()].flatMap((row) => row.processes.map((p) => p.pid)),
    )
    const startedBy = (one: Started) =>
      one.startedAtMs < asTold(startedAt, one)
        ? undefined
        : [...commands].findLast(
            ([, { from, to }]) =>
              one.startedAtMs >= from - SLACK_MS && one.startedAtMs <= (to ?? 0) + SLACK_MS,
          )
    const runsCommands = (one: LiveProcessInfo) =>
      NO_WORK.test(one.comm) || one.startedAtMs <= this.#readyAt || startedBy(one) !== undefined
    for (const one of descendants(live, new Set([agent]), runsCommands)) {
      if (known.has(one.pid) || NO_WORK.test(one.comm)) continue
      const by = startedBy(one)
      if (!by) continue
      const [id, { command }] = by
      const row = this.#rows.get(id) ?? { description: command, processes: [] }
      row.processes.push({ pid: one.pid, startedAtMs: one.startedAtMs })
      this.#rows.set(id, row)
      found = true
    }
    if (!found) return
    this.#check ??= setInterval(() => this.#drop(), CHECK_MS)
    this.#check.unref()
    this.#deps.changed([])
  }

  /** Takes off what has ended. */
  #drop(): void {
    const ended: string[] = []
    for (const [id, row] of this.#rows) {
      if (row.processes.some(({ pid }) => this.#deps.alive(pid))) continue
      this.#rows.delete(id)
      ended.push(id)
    }
    if (this.#rows.size === 0) {
      clearInterval(this.#check)
      this.#check = undefined
    }
    if (ended.length > 0) this.#deps.changed(ended)
  }
}

/** A moment as exact as this start is told: `ps` leaves the parts of a second out. */
const asTold = (moment: number, { startedAtMs }: Started) =>
  startedAtMs % 1000 === 0 ? moment - (moment % 1000) : moment

/**
 * Everything started under these, and on macOS and Linux what is left of their group. Windows
 * gives a number out again while the children of the program that had it still name it as their
 * parent: one that is older than its parent was started by somebody else. `through`: whether to
 * go on to what a program started itself.
 */
function descendants(
  live: readonly LiveProcessInfo[],
  roots: ReadonlySet<number>,
  through: (one: LiveProcessInfo) => boolean = () => true,
) {
  const byPid = new Map(live.map((one) => [one.pid, one]))
  const under = new Set(roots)
  const isChild = ({ ppid, startedAtMs }: LiveProcessInfo) =>
    under.has(ppid) && startedAtMs >= (byPid.get(ppid)?.startedAtMs ?? 0) - SLACK_MS
  // One whose parent is still in the group was started by that one.
  const isLeft = ({ ppid, pgid }: LiveProcessInfo) =>
    pgid !== undefined && roots.has(pgid) && byPid.get(ppid)?.pgid !== pgid
  const found = new Set<LiveProcessInfo>()
  for (let grown = true; grown;) {
    grown = false
    for (const one of live) {
      if (found.has(one) || roots.has(one.pid) || one.stat?.startsWith('Z')) continue
      if (!isChild(one) && !isLeft(one)) continue
      if (through(one)) under.add(one.pid)
      found.add(one)
      grown = true
    }
  }
  return found
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  ScheduleSchema,
  type Schedule,
  type ScheduleRule,
  type ScheduleRun,
  type ScheduleSetup,
  type ScheduleSkipReason,
} from '@harness/contracts'
import { z } from 'zod'

/**
 * A run that was due while the app was closed still runs at the next start
 * when it is at most this late; a later one is skipped and the list says so.
 */
export const SCHEDULE_LATE_LIMIT_MS = 12 * 60 * 60 * 1000
/**
 * The longest the book sleeps between checks. A computer that slept, or a
 * clock that was changed, wakes a long timer late or early; a check a minute
 * costs one comparison per schedule.
 */
const MAX_WAIT_MS = 60_000
/** Before the first check after a start, so the app is up before a run starts a chat. */
const FIRST_CHECK_DELAY_MS = 5_000
/** Occurrences walked to find the newest one missed; a year of a daily schedule is 365. */
const MAX_MISSED_WALK = 2_000
const DETAIL_MAX = 300

// ---------------------------------------------------------------------------
// Wall-clock time in a time zone
// ---------------------------------------------------------------------------

/** How long an answer about the computer's time zone is used before it is asked again. */
const TIME_ZONE_KEPT_MS = 60_000

/**
 * `ask`, answered from memory for a minute. Its first answer reads the runtime's language
 * data from disk, which took seconds on a computer busy starting up. A clock that went back,
 * or that a sleep moved on, asks again.
 */
export function keptTimeZone(ask: () => string, now: () => number = Date.now): () => string {
  let kept: { zone: string; at: number } | undefined
  return () => {
    const at = now()
    if (!kept || at < kept.at || at - kept.at >= TIME_ZONE_KEPT_MS) kept = { zone: ask(), at }
    return kept.zone
  }
}

/** The time zone of the computer the server runs on. */
export const localTimeZone = keptTimeZone(() => Intl.DateTimeFormat().resolvedOptions().timeZone)

type WallParts = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const partFormatters = new Map<string, Intl.DateTimeFormat>()

function wallParts(zone: string, instant: number): WallParts {
  let format = partFormatters.get(zone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
    partFormatters.set(zone, format)
  }
  const parts: Record<string, number> = {}
  for (const part of format.formatToParts(instant)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }
  return {
    year: parts['year'] ?? 1970,
    month: parts['month'] ?? 1,
    day: parts['day'] ?? 1,
    hour: parts['hour'] ?? 0,
    minute: parts['minute'] ?? 0,
    second: parts['second'] ?? 0,
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/** How far the zone's wall clock is ahead of UTC at `instant`. */
function zoneOffset(zone: string, instant: number): number {
  const wall = wallParts(zone, instant)
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  return asUtc - Math.floor(instant / 1000) * 1000
}

/**
 * The instant a wall-clock time happens in a zone. A time the clock skips
 * (02:30 on the night it springs forward) happens as late as the skip (03:30);
 * a time it shows twice (the night it falls back) happens once, at the later
 * of the two.
 */
export function wallTimeInstant(
  zone: string,
  date: { year: number; month: number; day: number },
  hour: number,
  minute: number,
): number {
  const wall = Date.UTC(date.year, date.month - 1, date.day, hour, minute)
  // The offsets on both sides of a change that night, whichever way the zone lies from UTC.
  const offsets = [zoneOffset(zone, wall - DAY_MS), zoneOffset(zone, wall + DAY_MS)]
  const shown = offsets
    .map((offset) => wall - offset)
    .filter((instant) => instant + zoneOffset(zone, instant) === wall)
  return shown.length > 0 ? Math.max(...shown) : wall - Math.min(...offsets)
}

function parseTime(time: string) {
  const [hour = 0, minute = 0] = time.split(':').map(Number)
  return { hour, minute }
}

function parseDate(date: string) {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number)
  return { year, month, day }
}

/**
 * A repeating schedule's next time worked out again, when the stored one lies later than it: the
 * clock went back (a wrong clock at boot, a manual change, a resumed VM) or the time zone changed
 * since it was stored, and the stored time would skip days. A one-time schedule keeps its time.
 */
function soonerDue(
  entry: Pick<Entry, 'schedule' | 'dueAt' | 'cameDueOn'>,
  now: number,
  zone: string,
): number | undefined {
  if (entry.schedule.rule.kind === 'once' || entry.dueAt === undefined) return undefined
  const next = nextDueOf(entry, now, zone)
  return next !== undefined && next < entry.dueAt ? next : undefined
}

/** The day an instant falls on in the zone. */
function dayOf(instant: number, zone: string): string {
  const { year, month, day } = wallParts(zone, instant)
  return `${year}-${month}-${day}`
}

/** An entry's next time. The day it came due on last is over, also when the clock went back. */
function nextDueOf(
  entry: Pick<Entry, 'schedule' | 'cameDueOn'>,
  now: number,
  zone: string,
): number | undefined {
  const { rule } = entry.schedule
  const next = nextDueAfter(rule, now, zone)
  return next !== undefined && dayOf(next, zone) === entry.cameDueOn
    ? nextDueAfter(rule, next, zone)
    : next
}

/** The first time the rule is due strictly after `after`; undefined when it never is again. */
export function nextDueAfter(rule: ScheduleRule, after: number, zone: string): number | undefined {
  // Another program says when.
  if (rule.kind === 'webhook') return undefined
  const { hour, minute } = parseTime(rule.time)
  if (rule.kind === 'once') {
    const at = wallTimeInstant(zone, parseDate(rule.date), hour, minute)
    return at > after ? at : undefined
  }
  const today = wallParts(zone, after)
  // Eight days covers every weekday set, and the case where today's time has passed.
  for (let offset = 0; offset <= 8; offset += 1) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + offset))
    if (rule.kind === 'weekdays' && !rule.days.includes(day.getUTCDay())) continue
    const at = wallTimeInstant(
      zone,
      { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate() },
      hour,
      minute,
    )
    if (at > after) return at
  }
  return undefined
}

/** The newest time the rule was due in `[from, now]`, given that it was due at `from`. */
function newestDue(rule: ScheduleRule, from: number, now: number, zone: string): number {
  let due = from
  for (let walked = 0; walked < MAX_MISSED_WALK; walked += 1) {
    const next = nextDueAfter(rule, due, zone)
    if (next === undefined || next > now) break
    due = next
  }
  return due
}

/** The new chat's title: the schedule's name and the day it was due. */
export function scheduledChatTitle(name: string, dueAt: number, zone: string): string {
  const day = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    month: 'short',
    day: 'numeric',
  }).format(dueAt)
  return `${name} · ${day}`
}

// ---------------------------------------------------------------------------
// The book
// ---------------------------------------------------------------------------

/** What the book needs from the server; a test gives it a clock it controls. */
export interface ScheduleHost {
  now(): number
  timeZone(): string
  /** The serialized book, as `write` last stored it. */
  read(): string | undefined
  write(value: string): void
  /** Every schedule, after any change. */
  changed(schedules: Schedule[]): void
  /** Undefined when the project can take a run, otherwise why not. */
  projectMissing(projectPath: string): string | undefined
  /** The account the schedule runs on is at a plan limit. */
  atLimit(setup: ScheduleSetup): boolean
  /** The chat still has a turn going (or waiting to go). */
  busy(threadId: string): boolean
  /** Start a new chat for the run and send its prompt; resolves with the chat's id. */
  start(schedule: Schedule, title: string): Promise<string>
  log?(line: string): void
}

export class ScheduleRefusedError extends Error {}

/**
 * The methods that make, change, pause, remove or run a schedule. Only the app's own window
 * (the connection that proved the launch's window token) may call them: not a phone, not a
 * page, not a local process such as an agent's shell. A schedule starts an agent with nobody
 * there, so only the person at the computer decides what it starts.
 */
export const SCHEDULE_WRITES: ReadonlySet<string> = new Set([
  'schedules.save',
  'schedules.setPaused',
  'schedules.remove',
  'schedules.runNow',
])

/** A schedule change that came from anything but the app's own window. */
export class ScheduleWindowOnlyError extends Error {
  constructor() {
    super('Schedules can be made and changed only in the app’s own window.')
    this.name = 'ScheduleWindowOnlyError'
  }
}

/**
 * Why a project cannot take a run, or undefined when it can: it must still be in the
 * project list (a project removed there takes its schedules' runs with it) and its folder
 * must still be there.
 */
export function projectUnavailable(
  projectPath: string,
  deps: {
    projects: readonly { path: string }[]
    resolve(path: string): string
    isDirectory(path: string): boolean
  },
): string | undefined {
  const resolved = deps.resolve(projectPath)
  if (!deps.projects.some((project) => deps.resolve(project.path) === resolved))
    return 'The project was removed from the list.'
  let present = false
  try {
    present = deps.isDirectory(resolved)
  } catch {
    // Gone or unreadable: either way no agent can work there.
  }
  return present ? undefined : "The project's folder is gone."
}

/** The settings a run's chat starts with: exactly the schedule's, nothing from a window. */
export function scheduledRunOptions(schedule: Schedule) {
  return {
    model: schedule.model,
    serviceTier: schedule.serviceTier,
    effort: schedule.effort,
    approval: schedule.approval,
    agent: schedule.agent,
    accountId: schedule.accountId,
  }
}
export type ScheduledRunOptions = ReturnType<typeof scheduledRunOptions>

/** What starting a run needs from the server; a test gives it fakes. */
export interface ScheduledRunServer {
  /** The server is shutting down: no agent may be started or prompted any more. */
  closing(): boolean
  startThread(schedule: Schedule, options: ScheduledRunOptions): Promise<{ id: string }>
  /** Store the chat's settings and title and tell the windows. */
  prepare(threadId: string, options: ScheduledRunOptions, title: string): void
  loadHistory(threadId: string): Promise<void>
  trackSubmission<T>(threadId: string, submit: () => Promise<T>): Promise<T>
  /**
   * Send the prompt. `origin` is always `unknown`: the prompt was not sent from this
   * computer's window, so any computer-use permission the chat could hold is taken back.
   */
  submitTurn(
    threadId: string,
    text: string,
    attachments: string[],
    options: {
      model?: string | undefined
      effort?: string | undefined
      serviceTier?: string | undefined
    },
    /** A fresh id, as a window sends one: with it the server keeps the prompt as the chat's
        user message, shown and copied as a typed one is. */
    clientSubmissionId: string,
    origin: 'unknown',
  ): Promise<unknown>
  /** The first prompt may have titled the chat: the schedule's title goes back on. */
  retitle(threadId: string, title: string): void
}

/** Start one run's chat and send its prompt, as `thread.start` and `thread.sendTurn` would. */
export async function startScheduledRun(
  server: ScheduledRunServer,
  schedule: Schedule,
  title: string,
): Promise<string> {
  const quitting = () => {
    if (server.closing()) throw new Error('The app is quitting.')
  }
  quitting()
  const options = scheduledRunOptions(schedule)
  const thread = await server.startThread(schedule, options)
  server.prepare(thread.id, options, title)
  // The chat may stay, empty; its agent is never prompted while the app quits.
  quitting()
  await server.trackSubmission(thread.id, async () => {
    await server.loadHistory(thread.id)
    quitting()
    return server.submitTurn(
      thread.id,
      schedule.prompt,
      [],
      { model: schedule.model, effort: schedule.effort, serviceTier: schedule.serviceTier },
      // The form the window's own messages have: without it the message has no restore point.
      `local:${crypto.randomUUID()}`,
      'unknown',
    )
  })
  server.retitle(thread.id, title)
  return thread.id
}

const StoredEntrySchema = z.object({
  schedule: ScheduleSchema,
  /** The pending due time; absent while paused and after a one-time schedule's turn. */
  dueAt: z.number().int().nonnegative().optional(),
  /** The day (in the zone of then) it last came due by itself, so a clock or a time zone that
      goes back does not start that day's run again. */
  cameDueOn: z.string().optional(),
  /** The chat of the newest started run, so a run never overlaps the one before. */
  threadId: z.string().min(1).optional(),
})
type Entry = z.infer<typeof StoredEntrySchema>
const StoredBookSchema = z.object({ version: z.literal(1), entries: z.array(z.unknown()) })

const SKIP_TEXT = {
  late: 'It was due while the app was closed and is now too late to run.',
  limit: "The schedule's account is at its plan limit.",
  folderMissing: "The project's folder is gone.",
  running: "The previous run's chat is still working.",
  error: 'The chat could not start.',
} satisfies Record<ScheduleSkipReason, string>

export class ScheduleBook {
  readonly #host: ScheduleHost
  readonly #lateLimitMs: number
  readonly #entries = new Map<string, Entry>()
  /** Schedules whose run is starting its chat right now. */
  readonly #starting = new Set<string>()
  #timer: ReturnType<typeof setTimeout> | undefined
  #started = false
  #disposed = false

  constructor(host: ScheduleHost, options: { lateLimitMs?: number } = {}) {
    this.#host = host
    this.#lateLimitMs = options.lateLimitMs ?? SCHEDULE_LATE_LIMIT_MS
    this.#load()
  }

  /** Begin checking; the first check waits until the app is up. */
  start(firstCheckDelayMs = FIRST_CHECK_DELAY_MS): void {
    if (this.#started || this.#disposed) return
    this.#started = true
    // With nothing waiting there is nothing to look for, and no time zone to ask.
    if (this.#earliest() !== undefined) this.#wait(firstCheckDelayMs)
  }

  /** Stop for good: no run starts after this, and nothing is written. */
  dispose(): void {
    this.#disposed = true
    this.#clearTimer()
  }

  list(): Schedule[] {
    return [...this.#entries.values()]
      .map((entry) => this.#view(entry))
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  save(request: {
    id?: string | undefined
    setup: ScheduleSetup
    confirmFullAccess?: boolean | undefined
  }): Schedule {
    this.#assertOpen()
    const { setup } = request
    if (setup.approval === 'full' && request.confirmFullAccess !== true) {
      throw new ScheduleRefusedError(
        'A schedule with full access runs with nobody watching. Confirm full access to save it.',
      )
    }
    const now = this.#host.now()
    const earlier = request.id === undefined ? undefined : this.#entries.get(request.id)
    if (request.id !== undefined && !earlier)
      throw new ScheduleRefusedError('That schedule no longer exists.')
    // With the same times, the day it already ran on stays over. Other times are another plan
    // for that day.
    const cameDueOn =
      earlier && isDeepStrictEqual(earlier.schedule.rule, setup.rule)
        ? earlier.cameDueOn
        : undefined
    const schedule: Schedule = ScheduleSchema.parse({
      ...setup,
      id: earlier?.schedule.id ?? crypto.randomUUID(),
      paused: earlier?.schedule.paused ?? false,
      createdAt: earlier?.schedule.createdAt ?? now,
      ...(earlier?.schedule.lastRun ? { lastRun: earlier.schedule.lastRun } : {}),
    })
    const dueAt = nextDueOf({ schedule, cameDueOn }, now, this.#host.timeZone())
    if (dueAt === undefined) throw new ScheduleRefusedError('That time has already passed.')
    const entry: Entry = {
      schedule,
      ...(schedule.paused ? {} : { dueAt }),
      ...(cameDueOn === undefined ? {} : { cameDueOn }),
      ...(earlier?.threadId ? { threadId: earlier.threadId } : {}),
    }
    this.#entries.set(schedule.id, entry)
    this.#commit()
    return this.#view(entry)
  }

  setPaused(id: string, paused: boolean): Schedule {
    this.#assertOpen()
    const entry = this.#entry(id)
    const { dueAt: _dueAt, ...rest } = entry
    // Resuming does not catch up on the runs a pause skipped.
    const dueAt = paused ? undefined : nextDueOf(entry, this.#host.now(), this.#host.timeZone())
    const next: Entry = {
      ...rest,
      schedule: { ...entry.schedule, paused },
      ...(dueAt === undefined ? {} : { dueAt }),
    }
    this.#entries.set(id, next)
    this.#commit()
    return this.#view(next)
  }

  remove(id: string): void {
    this.#assertOpen()
    if (!this.#entries.delete(id)) return
    this.#commit()
  }

  /** Run now, as if due; the next due time stays as it was. */
  async runNow(id: string): Promise<string> {
    this.#assertOpen()
    const entry = this.#entry(id)
    const now = this.#host.now()
    const run = await this.#run(entry, now, true)
    if (run.outcome === 'skipped') {
      throw new ScheduleRefusedError(run.detail ?? SKIP_TEXT[run.reason])
    }
    return run.threadId
  }

  /** Start or skip every run that is due. Resolves once their chats started. */
  async check(): Promise<void> {
    if (this.#disposed) return
    if (this.#earliest() === undefined) return
    const now = this.#host.now()
    const zone = this.#host.timeZone()
    const due: { id: string; dueAt: number }[] = []
    let changed = false
    for (const entry of this.#entries.values()) {
      if (entry.schedule.paused || entry.dueAt === undefined) continue
      if (entry.dueAt > now) {
        const sooner = soonerDue(entry, now, zone)
        if (sooner !== undefined) {
          this.#entries.set(entry.schedule.id, { ...entry, dueAt: sooner })
          changed = true
        }
        continue
      }
      const newest = newestDue(entry.schedule.rule, entry.dueAt, now, zone)
      const nextDue = nextDueAfter(entry.schedule.rule, now, zone)
      const { dueAt: _dueAt, ...rest } = entry
      const advanced: Entry = {
        ...rest,
        cameDueOn: dayOf(newest, zone),
        ...(nextDue === undefined ? {} : { dueAt: nextDue }),
      }
      this.#entries.set(entry.schedule.id, advanced)
      changed = true
      if (now - newest > this.#lateLimitMs) {
        this.#record(advanced, { outcome: 'skipped', dueAt: newest, at: now, reason: 'late' })
      } else {
        due.push({ id: entry.schedule.id, dueAt: newest })
      }
    }
    // Advanced and written before any run starts: a crash while one starts
    // loses that one run rather than starting it twice.
    if (changed) this.#commit()
    else this.#arm()
    await Promise.all(
      due.map(({ id, dueAt }) => {
        const entry = this.#entries.get(id)
        return entry ? this.#run(entry, dueAt, false) : undefined
      }),
    )
  }

  async #run(entry: Entry, dueAt: number, manual: boolean): Promise<ScheduleRun> {
    const id = entry.schedule.id
    const skip = (reason: ScheduleSkipReason, detail?: string): ScheduleRun => {
      const run: ScheduleRun = {
        outcome: 'skipped',
        dueAt,
        at: this.#host.now(),
        reason,
        ...(detail ? { detail: detail.slice(0, DETAIL_MAX) } : {}),
        ...(manual ? { manual: true as const } : {}),
      }
      // A refused "Run now" is answered to the person who asked; the list keeps
      // what the schedule itself last did.
      if (!manual) this.#recordCurrent(id, run)
      return run
    }
    if (this.#starting.has(id) || (entry.threadId !== undefined && this.#host.busy(entry.threadId)))
      return skip('running')
    const missing = this.#host.projectMissing(entry.schedule.projectPath)
    if (missing !== undefined) return skip('folderMissing', missing)
    if (this.#host.atLimit(entry.schedule)) return skip('limit')
    if (this.#disposed) return skip('error', 'The app is quitting.')
    this.#starting.add(id)
    try {
      const zone = this.#host.timeZone()
      const threadId = await this.#host.start(
        entry.schedule,
        scheduledChatTitle(entry.schedule.name, dueAt, zone),
      )
      const run: ScheduleRun = {
        outcome: 'started',
        dueAt,
        at: this.#host.now(),
        threadId,
        ...(manual ? { manual: true as const } : {}),
      }
      this.#recordCurrent(id, run, threadId)
      return run
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.#host.log?.(`[schedules] ${entry.schedule.name}: ${detail}`)
      const run: ScheduleRun = {
        outcome: 'skipped',
        dueAt,
        at: this.#host.now(),
        reason: 'error',
        ...(detail ? { detail: detail.slice(0, DETAIL_MAX) } : {}),
        ...(manual ? { manual: true as const } : {}),
      }
      this.#recordCurrent(id, run)
      return run
    } finally {
      this.#starting.delete(id)
    }
  }

  /** Record a run on the schedule as it is now: it may have been changed meanwhile. */
  #recordCurrent(id: string, run: ScheduleRun, threadId?: string): void {
    const current = this.#entries.get(id)
    // Removed while it started, or the app is quitting: the chat stays, the book does not change.
    if (!current || this.#disposed) return
    this.#record(threadId ? { ...current, threadId } : current, run)
    this.#commit()
  }

  #record(entry: Entry, run: ScheduleRun): void {
    this.#entries.set(entry.schedule.id, {
      ...entry,
      schedule: { ...entry.schedule, lastRun: run },
    })
  }

  #view(entry: Entry): Schedule {
    const { nextRunAt: _nextRunAt, ...schedule } = entry.schedule
    return entry.dueAt === undefined || schedule.paused
      ? schedule
      : { ...schedule, nextRunAt: entry.dueAt }
  }

  #entry(id: string): Entry {
    const entry = this.#entries.get(id)
    if (!entry) throw new ScheduleRefusedError('That schedule no longer exists.')
    return entry
  }

  #assertOpen(): void {
    if (this.#disposed) throw new ScheduleRefusedError('The app is quitting.')
  }

  #load(): void {
    const raw = this.#host.read()
    if (raw === undefined) return
    let book: z.infer<typeof StoredBookSchema>
    try {
      book = StoredBookSchema.parse(JSON.parse(raw))
    } catch (error) {
      this.#host.log?.(`[schedules] the saved schedules could not be read: ${String(error)}`)
      return
    }
    for (const value of book.entries) {
      const parsed = StoredEntrySchema.safeParse(value)
      // A time the clock or the zone has moved since is put right by the first check: asking
      // for the zone here would hold up the start.
      if (parsed.success) this.#entries.set(parsed.data.schedule.id, parsed.data)
      else this.#host.log?.('[schedules] one saved schedule could not be read and was left out')
    }
  }

  #commit(): void {
    if (this.#disposed) return
    this.#host.write(JSON.stringify({ version: 1, entries: [...this.#entries.values()] }))
    this.#host.changed(this.list())
    this.#arm()
  }

  /** The first time any schedule is due; undefined when none is waiting. */
  #earliest(): number | undefined {
    let earliest: number | undefined
    for (const entry of this.#entries.values()) {
      if (entry.schedule.paused || entry.dueAt === undefined) continue
      if (earliest === undefined || entry.dueAt < earliest) earliest = entry.dueAt
    }
    return earliest
  }

  #arm(): void {
    if (!this.#started || this.#disposed) return
    const earliest = this.#earliest()
    if (earliest === undefined) {
      this.#clearTimer()
      return
    }
    this.#wait(Math.max(0, earliest - this.#host.now()))
  }

  #wait(delay: number): void {
    this.#clearTimer()
    this.#timer = setTimeout(
      () => {
        this.#timer = undefined
        void this.check().catch((error: unknown) => {
          this.#host.log?.(`[schedules] check failed: ${String(error)}`)
          this.#arm()
        })
      },
      Math.min(delay, MAX_WAIT_MS),
    )
    this.#timer.unref?.()
  }

  #clearTimer(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
  }
}

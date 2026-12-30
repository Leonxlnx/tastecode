/**
 * Scheduled chats as the window knows them (Settings › Schedules): a small store outside React,
 * read with useSchedules(), fed by the engine's `schedules.state` (engine/schedules/service.ts),
 * which answers from TasteCode's server. Asked for the first time when something reads it.
 *
 * Without a server to ask (a plain browser with no engine) there are no schedules: the state
 * says so at once.
 */
import { useSyncExternalStore } from 'react'
import type { ScheduleDraft, ScheduledChat, SchedulesState, ScheduleWhen } from '@yolren/contracts'
import { host } from '../../host'
import { CLOCK, plainYear, WORDS } from '../../locale'
import { askSettings } from '../../settingsAsk'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const NOTHING: SchedulesState = { known: false, available: true, list: [] }

let state: SchedulesState = host.engine ? NOTHING : { known: true, available: false, list: [] }
let watching = false
const listeners = new Set<() => void>()

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'schedules.state') return
    state = message.schedules
    for (const listener of listeners) listener()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!watching && host.engine) {
    watching = true
    host.send({ type: 'schedules.watch' })
  }
  return () => void listeners.delete(listener)
}

export const useSchedules = () => useSyncExternalStore(subscribe, () => state)

/** The project Settings › Schedules shows alone: the one whose menu opened it ("Schedules…"),
    until "Show all" is pressed. Undefined: every project's. */
let onlyProject: string | undefined
const onlyListeners = new Set<() => void>()
const subscribeOnly = (listener: () => void) => {
  onlyListeners.add(listener)
  return () => void onlyListeners.delete(listener)
}
function setOnlyProject(project: string | undefined) {
  onlyProject = project
  for (const listener of onlyListeners) listener()
}
export const useSchedulesProject = () => useSyncExternalStore(subscribeOnly, () => onlyProject)

/** A project's menu: Settings › Schedules with that project's schedules alone. */
export function showSchedulesOf(project: string) {
  setOnlyProject(project)
  askSettings('schedules')
}
export const showAllSchedules = () => setOnlyProject(undefined)

export const saveSchedule = (draft: ScheduleDraft) => host.send({ type: 'schedules.save', draft })
export const pauseSchedule = (id: string, paused: boolean) =>
  host.send({ type: 'schedules.pause', id, paused })
export const removeSchedule = (id: string) => host.send({ type: 'schedules.remove', id })
/** Reads the list again after a read that failed. */
export const readSchedules = () => host.send({ type: 'schedules.watch' })
export const runSchedule = (id: string) => host.send({ type: 'schedules.run', id })
export const continueRun = (id: string) => host.send({ type: 'schedules.continueRun', id })
export const endRun = (id: string) => host.send({ type: 'schedules.endRun', id })
/** Asks for a schedule's address, which arrives in the state (`webhook`). */
export const askWebhook = (id: string, renew = false) =>
  host.send({ type: 'schedules.webhook', id, ...(renew ? { renew } : {}) })

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** Monday first, as a week is usually read. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0] as const
export const dayName = (day: number) => DAY_NAMES[day] ?? ''

/** "2026-12-18" as "Fri, Dec 18 2026"; what isn't a date stays as it is. */
function dateText(date: string): string {
  const day = new Date(`${date}T12:00:00`)
  if (!DATE_PATTERN.test(date) || Number.isNaN(day.getTime())) return date
  return plainYear(
    day.toLocaleDateString(WORDS, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }),
  )
}

/** "Every day at 09:00", "Mon, Wed, Fri at 09:00", "Once, on Fri, Dec 18 2026 at 09:00". */
export function whenText(when: ScheduleWhen): string {
  if (when.kind === 'webhook') return 'When a program starts it'
  if (when.kind === 'daily') return `Every day at ${when.time}`
  if (when.kind === 'once') return `Once, on ${dateText(when.date)} at ${when.time}`
  const days = WEEK.filter((day) => when.days.includes(day))
  if (days.length === 7) return `Every day at ${when.time}`
  if (days.length === 5 && !days.includes(0) && !days.includes(6)) return `Weekdays at ${when.time}`
  return `${days.map(dayName).join(', ')} at ${when.time}`
}

const NEAR: Record<number, string> = { [-1]: 'yesterday', 0: 'today', 1: 'tomorrow' }

/** A name for what a prompt asks: its first sentence, as far as it fits into a row. */
export function nameOf(prompt: string): string {
  const line = prompt.trim().split('\n')[0]!
  const words = (line.split(/(?<=[.!?])\s/)[0] ?? line).replace(/[\s.,;:!?]+$/, '')
  if (words.length <= NAME_ROOM) return words
  const cut = words.slice(0, NAME_ROOM)
  const at = cut.lastIndexOf(' ')
  return `${(at > NAME_ROOM / 2 ? cut.slice(0, at) : cut).replace(/[\s.,;:]+$/, '')}…`
}
const NAME_ROOM = 48

/** "today, 09:00", else "Fri, Dec 18, 09:00": a run's time, on the computer's own clock. */
export function runTime(at: number, now = Date.now()): string {
  const date = new Date(at)
  const from = new Date(now)
  const midnight = (one: Date) => Date.UTC(one.getFullYear(), one.getMonth(), one.getDate())
  const day =
    NEAR[(midnight(date) - midnight(from)) / 86_400_000] ??
    date.toLocaleDateString(WORDS, { weekday: 'short', day: 'numeric', month: 'short' })
  const time = date.toLocaleTimeString(WORDS, CLOCK)
  return `${day}, ${time}`
}

const SKIPPED: Record<
  NonNullable<Extract<ScheduledChat['last'], { outcome: 'skipped' }>>['reason'],
  string
> = {
  // A run is still made up for when the app opens soon enough after it.
  late: 'Skipped: the app was closed for too long',
  limit: 'Skipped: the account was at its limit',
  folderMissing: 'Skipped: the project’s folder is gone',
  running: 'Skipped: the run before was still working',
  error: 'Didn’t start',
}

/** What the last run did, in a line. */
export function lastText(last: NonNullable<ScheduledChat['last']>): string {
  if (last.outcome === 'started') return `Ran ${runTime(last.at)}${last.manual ? ' (by hand)' : ''}`
  const base = `${SKIPPED[last.reason]} (${runTime(last.due)})`
  return last.detail && last.reason === 'error' ? `${base}: ${last.detail}` : base
}

/** Where a run with steps stands, in a line; its last step's words when it stopped. */
export function progressText(progress: NonNullable<ScheduledChat['progress']>): string {
  const step = `step ${progress.step} of ${progress.of}`
  if (progress.state === 'asking') return `Waits for you before ${step}`
  if (progress.state === 'running') return `Working on ${step}`
  return progress.detail ?? `Stopped at ${step}`
}

/** Today's date as the form's date field takes it, in this computer's time zone. */
export function today(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
export const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

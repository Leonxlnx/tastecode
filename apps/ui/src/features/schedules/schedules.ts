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
import { plainYear, WORDS } from '../../locale'
import { askSettings } from '../../settingsAsk'
import { clockWords, dayAndTime } from '../../when'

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

/** "09:00" as this person's computer has the time, like every other time in the app. */
export function hourText(time: string): string {
  const [hours = 0, minutes = 0] = time.split(':').map(Number)
  return TIME_PATTERN.test(time) ? clockWords(new Date(2026, 0, 1, hours, minutes).getTime()) : time
}

/** "Every day at 9:00 AM", "Mon, Wed, Fri at 9:00 AM", "Once, on Fri, Dec 18 2026 at 9:00 AM". */
export function whenText(when: ScheduleWhen): string {
  if (when.kind === 'webhook') return 'When a program starts it'
  const time = hourText(when.time)
  if (when.kind === 'daily') return `Every day at ${time}`
  if (when.kind === 'once') return `Once, on ${dateText(when.date)} at ${time}`
  const days = WEEK.filter((day) => when.days.includes(day))
  if (days.length === 7) return `Every day at ${time}`
  if (days.length === 5 && !days.includes(0) && !days.includes(6)) return `Weekdays at ${time}`
  return `${days.map(dayName).join(', ')} at ${time}`
}

/** The order of the list: what needs you or works, then the one that runs next. After them those
    a program starts, the paused ones and those that are done, each as they were made. */
export function inOrder(list: readonly ScheduledChat[]): ScheduledChat[] {
  const part = ({ progress, paused, next, when }: ScheduledChat) =>
    progress?.state === 'asking'
      ? 0
      : progress?.state === 'running'
        ? 1
        : paused
          ? 4
          : next !== undefined
            ? 2
            : when.kind === 'webhook'
              ? 3
              : 5
  const by = (one: ScheduledChat) => (part(one) === 2 ? one.next! : one.created)
  return list.toSorted(
    (a, b) => part(a) - part(b) || by(a) - by(b) || a.created - b.created || (a.id < b.id ? -1 : 1),
  )
}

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
export function lastText(last: NonNullable<ScheduledChat['last']>, now: number): string {
  if (last.outcome === 'started')
    return `Ran ${dayAndTime(last.at, now)}${last.manual ? ' (by hand)' : ''}`
  const base = `${SKIPPED[last.reason]} (${dayAndTime(last.due, now)})`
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

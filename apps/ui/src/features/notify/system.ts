/**
 * A notification of the system's, and what the system does with it. In the desktop app the shell
 * shows it, knows what became of it and takes it back (apps/desktop/src/system-notes.ts); in a
 * browser the page does, as far as the browser lets it.
 */
import type { NotificationState, SentNote, SystemNote } from '@yolren/contracts'
import { PRODUCT_NAME } from '../../product'
import { notifySound, playSound } from './sound'

const shell = () => window.yolren

const listeners = new Set<(tag: string) => void>()
/** Called with the tag of a note that was pressed: a chat's id, or what `places.ts` knows. */
export function onNotified(listener: (tag: string) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export function pressed(tag: string) {
  window.focus()
  if (tag) for (const listener of listeners) listener(tag)
}
shell()?.onNotificationClick?.(pressed)
shell()?.onNotificationSound?.(playSound)

/** Several at once make one sound. */
const ONE_SOUND_MS = 2_000
let sounded = -Infinity

const noteOf = (title: string, body: string, tag: string, urgent: boolean): SystemNote => {
  const now = Date.now()
  const silent = !notifySound() || now - sounded < ONE_SOUND_MS
  if (!silent) sounded = now
  return { title, body, tag, ...(silent ? { silent } : {}), ...(urgent ? { urgent } : {}) }
}

/** What stands in the browser's list, by its tag. */
const standing = new Map<string, Notification>()

/** `urgent`: it needs the person; Windows shows it also while Do not disturb is on. */
export function showNotification(
  title: string,
  body: string,
  tag: string,
  urgent = false,
): boolean {
  const own = shell()
  if (own?.notify) {
    own.notify(noteOf(title, body, tag, urgent))
    return true
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
  const note = noteOf(title, body, tag, urgent)
  const shown = new Notification(note.title, note)
  shown.onclick = () => pressed(tag)
  shown.onclose = () => {
    if (standing.get(tag) === shown) standing.delete(tag)
  }
  if (tag) standing.set(tag, shown)
  return true
}

/** These were seen: they go from the system's list. */
export function takeBack(tags: string[]) {
  if (tags.length === 0) return
  shell()?.notifications?.seen(tags)
  for (const tag of tags) standing.get(tag)?.close()
}

/** What the system does with this app's notifications now; `fresh`: not as it was a moment ago. */
export async function notificationState(fresh = false): Promise<NotificationState> {
  const own = shell()
  if (own) return (await own.notifications?.state(fresh).catch(() => undefined)) ?? 'unknown'
  if (typeof Notification === 'undefined') return 'unknown'
  const { permission } = Notification
  return permission === 'denied' ? 'app-off' : permission === 'default' ? 'unasked' : 'on'
}

export const openNotificationSettings = () => shell()?.notifications?.openSettings()
/** Only the desktop app can lead to the system's page. */
export const canOpenNotificationSettings = () => !!shell()?.notifications

export type { SentNote }

/** Shows one that needs the person, and says what came of it. */
export async function showUrgent(title: string, body: string, tag: string): Promise<SentNote> {
  const own = shell()
  if (own?.notifications) {
    const note = noteOf(title, body, tag, true)
    const came = await own.notifications.test(note).catch(() => undefined)
    return came ?? { sent: false, state: 'unknown' }
  }
  const sent = showNotification(title, body, tag, true)
  return { sent, state: await notificationState(true) }
}

/** Sends one to look at, as one that needs you comes: Windows asks about those with the first. */
export async function testNotification(): Promise<SentNote> {
  if (!shell() && typeof Notification !== 'undefined' && Notification.permission === 'default')
    await Notification.requestPermission()
  sounded = -Infinity
  return showUrgent(PRODUCT_NAME, 'Notifications are on. A chat that needs you shows here.', '')
}

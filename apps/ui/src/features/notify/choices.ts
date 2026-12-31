/**
 * What the app tells you about: a chat that is done, one that needs you, one that stopped on an
 * error. Kept on this computer, for every window of it.
 *
 * The server keeps one word for all of it (`preferences.notify`: every time, only when a chat
 * needs you, never), which the setup asks and an agent can read. The three choices say more, and
 * give way to that word where it says something else: it was changed on another device.
 */
import { useSyncExternalStore } from 'react'
import { savePreference } from '../../engine/preferences'

export type NotifyLevel = 'all' | 'needs-you' | 'off'
export type NewsKind = 'done' | 'needs' | 'failed'
export type About = Readonly<Record<NewsKind, boolean>>

const LEVEL_KEY = 'yolren.notify'
const ABOUT_KEY = 'yolren.notify.about'

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function notifyLevel(): NotifyLevel {
  const saved = read(LEVEL_KEY)
  return saved === 'needs-you' || saved === 'off' ? saved : 'all'
}

const OF_LEVEL: Readonly<Record<NotifyLevel, About>> = {
  all: { done: true, needs: true, failed: true },
  // A chat that stopped on an error goes no further without you either.
  'needs-you': { done: false, needs: true, failed: true },
  off: { done: false, needs: false, failed: false },
}

const levelOf = (about: About): NotifyLevel =>
  about.done ? 'all' : about.needs || about.failed ? 'needs-you' : 'off'

function kept(saved: string | null): About | undefined {
  try {
    const about: unknown = JSON.parse(saved ?? 'null')
    if (typeof about !== 'object' || about === null) return undefined
    const { done, needs, failed } = about as Record<string, unknown>
    if ([done, needs, failed].some((one) => typeof one !== 'boolean')) return undefined
    return { done, needs, failed } as About
  } catch {
    return undefined
  }
}

let seen: { from: string | null; level: NotifyLevel; about: About } | undefined

/** The same object while nothing changed. */
export function notifyAbout(): About {
  const level = notifyLevel()
  const from = read(ABOUT_KEY)
  if (seen?.level !== level || seen.from !== from) {
    const own = kept(from)
    seen = { from, level, about: own && levelOf(own) === level ? own : OF_LEVEL[level] }
  }
  return seen.about
}

const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
addEventListener('storage', (e) => {
  if (e.key === LEVEL_KEY || e.key === ABOUT_KEY) tell()
})

export const useNotifyAbout = () => useSyncExternalStore(subscribe, notifyAbout)
export const useNotifyLevel = () => useSyncExternalStore(subscribe, notifyLevel)

export function setNotifyAbout(about: About) {
  const level = levelOf(about)
  try {
    localStorage.setItem(ABOUT_KEY, JSON.stringify(about))
    localStorage.setItem(LEVEL_KEY, level)
  } catch {}
  savePreference({ notify: level })
  tell()
}

export const setNotifyLevel = (level: NotifyLevel) => setNotifyAbout(OF_LEVEL[level])

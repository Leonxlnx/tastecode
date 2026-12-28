/**
 * The pages opened in the Browser, newest first (Settings › Browser): kept on this computer only,
 * in the app's own storage. What an agent opens in its own session is not among them, nor pages of
 * this computer (a dev server is opened a hundred times a day).
 */
import { useSyncExternalStore } from 'react'

export type Visit = { url: string; title: string; at: number }

const KEY = 'yolren.browser.history'
/** About a few months of use, and small enough to be kept in one piece. */
const MOST = 1000

function load(): Visit[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter(
      (one): one is Visit =>
        !!one &&
        typeof one.url === 'string' &&
        typeof one.title === 'string' &&
        typeof one.at === 'number',
    )
  } catch {
    return []
  }
}

let visits = load()
const listeners = new Set<() => void>()

function keep(next: Visit[]) {
  visits = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {}
  for (const listener of listeners) listener()
}

// Another window opened a page, or forgot one.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    visits = load()
    for (const listener of listeners) listener()
  })

const LOCAL = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|.*\.localhost$)/

/** Whether a page is one to remember. */
export function isRemembered(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url)
    return (protocol === 'https:' || protocol === 'http:') && !LOCAL.test(hostname)
  } catch {
    return false
  }
}

/** A page came up. The same one again right after (a reload, a step inside it) is one visit. */
export function visited(url: string, now = Date.now()) {
  if (!isRemembered(url)) return
  const [last, ...rest] = visits
  if (last?.url === url) return keep([{ ...last, at: now }, ...rest])
  keep([{ url, title: '', at: now }, ...visits].slice(0, MOST))
}

/** Its title comes a little after the page. */
export function titled(url: string, title: string) {
  const at = visits.findIndex((one) => one.url === url)
  if (at < 0 || visits[at]!.title === title) return
  keep(visits.map((one, i) => (i === at ? { ...one, title } : one)))
}

export const forgetVisit = (visit: Visit) => keep(visits.filter((one) => one !== visit))
export const forgetVisits = () => keep([])

export const useVisits = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => visits,
  )

/** For tests: read from the storage again. */
export function reloadVisits() {
  visits = load()
}

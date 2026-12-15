/**
 * The Browser's recent addresses: the web pages the user opened in his own session, newest first,
 * kept in this window's storage so the start page can offer them again. An agent's pages are never
 * kept (they run in the agent's session), nor anything that isn't an http or https page. Clearing
 * the Browser's data forgets them too.
 */
import { useSyncExternalStore } from 'react'

const KEY = 'yolren.browser.recent'
export const RECENT_KEPT = 8

let cache: readonly string[] | undefined
const listeners = new Set<() => void>()

function read(): readonly string[] {
  if (cache) return cache
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    cache = Array.isArray(parsed)
      ? parsed
          .filter((x): x is string => typeof x === 'string' && isWebPage(x))
          .slice(0, RECENT_KEPT)
      : []
  } catch {
    cache = []
  }
  return cache
}

function write(next: readonly string[]) {
  cache = next
  try {
    if (next.length) localStorage.setItem(KEY, JSON.stringify(next))
    else localStorage.removeItem(KEY)
  } catch {
    // Storage full or unavailable: the list lasts for this window only.
  }
  for (const listener of listeners) listener()
}

const isWebPage = (url: string) => /^https?:\/\/[^/?#\s]+/i.test(url)

/** The same page in another spelling (a last slash, a fragment) is one entry. */
const keyOf = (url: string) => url.replace(/#.*$/, '').replace(/\/$/, '')

/** A page the user opened in his own session: it goes first. */
export function rememberPage(url: string) {
  if (!isWebPage(url)) return
  const list = read()
  if (list[0] && keyOf(list[0]) === keyOf(url)) return
  write([url, ...list.filter((one) => keyOf(one) !== keyOf(url))].slice(0, RECENT_KEPT))
}

export function forgetPage(url: string) {
  write(read().filter((one) => one !== url))
}

/** Clearing the Browser's data forgets every recent address. */
export function forgetRecentPages() {
  write([])
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useRecentPages(): readonly string[] {
  return useSyncExternalStore(subscribe, read)
}

/** For tests: forget what was read, so the next read is from storage. */
export function resetRecentForTests() {
  cache = undefined
}

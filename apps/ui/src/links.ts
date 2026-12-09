import { useSyncExternalStore } from 'react'
import type { InstalledBrowser } from '@yolren/contracts'
import { canBrowseHere, openInTab } from './browse'
import { host } from './host'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type OpenIn = 'tab' | 'app'

type Links = { openIn: OpenIn; browser: string; browsers: InstalledBrowser[] | null }

const KEY = 'yolren.links'

function load(): Links {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Links> | null
    return {
      openIn: saved?.openIn === 'tab' ? 'tab' : 'app',
      browser: typeof saved?.browser === 'string' ? saved.browser : '',
      browsers: null,
    }
  } catch {
    return { openIn: 'app', browser: '', browsers: null }
  }
}

let state = load()
const listeners = new Set<() => void>()

function set(change: Partial<Links>) {
  state = { ...state, ...change }
  try {
    localStorage.setItem(KEY, JSON.stringify({ openIn: state.openIn, browser: state.browser }))
  } catch {}
  for (const listener of listeners) listener()
}

export const useLinks = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )

export const setOpenIn = (openIn: OpenIn) => set({ openIn })
export const setBrowser = (browser: string) => set({ browser })

let asked = false
export function askBrowsers() {
  if (asked || !host.available) return
  asked = true
  host.send({ type: 'browsers.list' })
}

if (host.available)
  host.on((message) => {
    if (message.type === 'browsers.list') set({ browsers: message.browsers })
  })

export function browserName(links: Links = state) {
  const all = links.browsers ?? []
  const chosen = all.find((one) => one.id === links.browser) ?? all.find((one) => one.default)
  return chosen?.name ?? 'your browser'
}

export const isLocal = (url: string) =>
  /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$|\?|#)/i.test(url)

export const isWebLink = (url: string) =>
  /^https:\/\/\S+$/i.test(url) ||
  (/^http:\/\/\S+$/i.test(url) && isLocal(url) && !/^http:\/\/0\.0\.0\.0/i.test(url))

function openApp(url: string) {
  if (host.available)
    host.send({ type: 'link.open', url, ...(state.browser ? { browser: state.browser } : {}) })
  else window.open(url, '_blank', 'noopener,noreferrer')
}

export function openLink(url: string, where?: OpenIn) {
  if (!isWebLink(url)) return
  const how = where ?? state.openIn
  if (how === 'tab' && canBrowseHere()) {
    void openInTab(url).then((opened) => {
      if (!opened) openApp(url)
    })
    return
  }
  openApp(url)
}

askBrowsers()

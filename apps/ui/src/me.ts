import { useSyncExternalStore } from 'react'
import type { Profile, ProfileStats } from '@yolren/contracts'
import logo from './assets/logo.png'
import { host, request } from './host'
import { PRODUCT_NAME } from './product'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const KEY = 'yolren.profile'
export const NAME_MAX = 60

function loadKept(): Profile {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Profile> | null
    const name = typeof saved?.name === 'string' ? saved.name.slice(0, NAME_MAX) : ''
    const picture = saved?.picture
    return typeof picture === 'string' && picture.startsWith('data:image/')
      ? { name, picture }
      : { name }
  } catch {
    return { name: '' }
  }
}

let me = loadKept()
const listeners = new Set<() => void>()

function set(next: Profile) {
  me = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {}
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

if (host.available) {
  host.on((message) => {
    if (message.type === 'profile.state') set(message.profile)
  })
  host.send({ type: 'profile.watch' })
} else {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    me = loadKept()
    for (const listener of listeners) listener()
  })
}

export const useMe = () => useSyncExternalStore(subscribe, () => me)

export const faceOf = (profile: Profile) => profile.picture ?? logo

export const shownName = (profile: Profile) => profile.name.trim() || PRODUCT_NAME

export function saveMe(change: { name?: string; picture?: string | null }) {
  const name =
    change.name === undefined ? me.name : change.name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
  const picture = change.picture === undefined ? me.picture : (change.picture ?? undefined)
  const next: Profile = picture ? { name, picture } : { name }
  if (next.name === me.name && next.picture === me.picture) return
  set(next)
  if (host.available) host.send({ type: 'profile.save', profile: next })
}

export type StatsRead = { stats: ProfileStats | null; failed?: boolean }

let kept: { stats: ProfileStats; at: number } | null = null

export const keptStats = () => kept?.stats ?? null

/** The server's totals over its chats, or `failed` when it couldn't answer and none were read
    before; neither where there's no server. */
export async function readStats(): Promise<StatsRead> {
  if (!host.engine) return { stats: null }
  const { stats } = await request((id) => ({ type: 'profile.stats', id }), 'profile.stats')
  if (stats) kept = { stats, at: Date.now() }
  return kept ? { stats: kept.stats } : { stats: null, failed: true }
}

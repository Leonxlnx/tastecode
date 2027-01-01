/**
 * What the chat box's `$` can hand the agent by name (ResourceMenu.tsx), known by the words it
 * stands for in a message (tokens.ts): so a draft, an edit and a sent message draw `$pdf` or
 * `@linear` as the chip it was picked as. Known are those of every list read since the window
 * opened (resources.ts) and the ones sent lately, which are kept over a restart and also stand
 * first in the menu.
 */
import { useSyncExternalStore } from 'react'
import type { ResourceItem, ResourceList } from '@yolren/contracts'
import { companyOf } from '../../engine/lib/company-marks'
import { connectionMark, markOf } from '../../brands'
import { spellings, tokensIn } from './tokens'

export type PickKind = 'skill' | 'server' | 'tool'

/** What a pick looks like, wherever it stands. */
export type Look = { kind: PickKind; name: string; about?: string; address?: string; of?: string }

/** One the menu lists. `of`: the server whose tool it is. */
export type Pick = ResourceItem & { kind: PickKind; of?: string }

const KEY = 'yolren.picks'
/** At most this many are kept; the oldest go first. */
const MOST = 60

type Kept = { token: string } & Look

const isKept = (one: unknown): one is Kept => {
  const { token, kind, name } = (one ?? {}) as Partial<Kept>
  return (
    typeof token === 'string' &&
    typeof name === 'string' &&
    (kind === 'skill' || kind === 'server' || kind === 'tool')
  )
}

/** The latest first. */
let lately: Kept[] = read()
const listed = new Map<string, Look>()
const listeners = new Set<() => void>()
/** Grows with every change, for what is drawn from it. */
let version = 0

function read(): Kept[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter(isKept).slice(0, MOST) : []
  } catch {
    return []
  }
}

const tell = () => {
  version += 1
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** A server's tools, as things to pick. */
export const toolsOf = (server: ResourceItem): Pick[] =>
  (server.tools ?? []).map((tool) => ({
    id: tool.token,
    kind: 'tool',
    name: tool.name,
    token: tool.token,
    description: tool.description,
    scope: server.scope,
    of: server.name,
    ...(server.address ? { address: server.address } : {}),
  }))

const lookFor = ({ kind, name, description, address, of }: Pick): Look => ({
  kind,
  name,
  ...(description ? { about: description } : {}),
  ...(address ? { address } : {}),
  ...(of ? { of } : {}),
})

/** What a list read from the engine can be known by. */
export function learn(list: ResourceList) {
  const kind = list.kind === 'skills' ? 'skill' : 'server'
  let changed = false
  const add = (pick: Pick) => {
    const was = listed.get(pick.token)
    if (was?.name === pick.name && was.about === (pick.description || undefined)) return
    listed.set(pick.token, lookFor(pick))
    changed = true
  }
  for (const item of list.items) {
    // One listed twice is the first of them, as in the menu.
    if (list.items.find((one) => one.token === item.token) !== item) continue
    add({ ...item, kind })
    for (const tool of toolsOf(item)) add(tool)
  }
  if (changed) tell()
}

/** What a token in some words stands for; undefined: nothing known, so it is only words. */
export function lookOf(token: string): Look | undefined {
  return listed.get(token) ?? lately.find((one) => one.token === token)
}

/** The picks in a text, each where it stands. */
export function picksIn(text: string): { token: string; at: number; look: Look }[] {
  return tokensIn(text).flatMap(({ token, at }) => {
    for (const one of spellings(token)) {
      const look = lookOf(one)
      if (look) return [{ token: one, at, look }]
    }
    return []
  })
}

/** The picks a sent message names are the ones used last. */
export function used(text: string) {
  const now = picksIn(text).map(({ token, look }) => ({ token, ...look }))
  if (now.length === 0) return
  const fresh = now.filter((one, at) => now.findIndex((other) => other.token === one.token) === at)
  lately = [
    ...fresh.toReversed(),
    ...lately.filter((one) => !fresh.some((other) => other.token === one.token)),
  ].slice(0, MOST)
  try {
    localStorage.setItem(KEY, JSON.stringify(lately))
  } catch {
    // Full or refused: they last until the window closes.
  }
  tell()
}

/** The tokens used lately, the latest first. */
export const usedLately = (): string[] => lately.map((one) => one.token)

/** Draws again when more picks are known. */
export const usePicks = () =>
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  )

/** The picture of a pick's mark; undefined for a skill that is nobody's: the skills' own icon. */
export function markFor({ kind, name, of, address }: Look): string | undefined {
  if (kind !== 'skill') return connectionMark({ name: of ?? name, address })
  const company = companyOf({ name })
  return company && markOf(company)
}

/** What a pick is, for its hover and a screen reader. */
export const kindWords = ({ kind, of }: Look): string =>
  kind === 'skill' ? 'Skill' : kind === 'server' ? 'MCP server' : `Tool of ${of ?? 'a server'}`

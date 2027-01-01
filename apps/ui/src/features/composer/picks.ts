/**
 * What the chat box's `$` can hand the agent by name (ResourceMenu.tsx), known by the words it
 * stands for in a message (tokens.ts): so a draft, an edit and a sent message draw `$pdf` or
 * `@linear` as the chip it was picked as. Known are those of every list read since the window
 * opened (resources.ts) and the ones sent lately, which are kept over a restart and also stand
 * first in the menu. In the box only what its chat has counts, as soon as that is read.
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

/** Whose names a box's are: of the agent, its account and the project its message goes to. */
export type Whose = { cwd: string | null; agent: string; account: string }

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
let lately: Kept[] = kept()
const listed = new Map<string, Look>()
/** The same by whose they are, for each list read, and those only the agent's commands name. */
const read = new Map<string, Map<string, Look>>()
const named = new Map<string, Map<string, Look>>()
const placeOf = (kind: ResourceList['kind'], { cwd, agent, account }: Whose) =>
  [kind, agent, cwd ?? '', account].join('\0')
const listeners = new Set<() => void>()
/** Grows with every change, for what is drawn from it. */
let version = 0

function kept(): Kept[] {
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

const alike = (one: ReadonlyMap<string, Look> | undefined, now: ReadonlyMap<string, Look>) =>
  [...now].every(([token, look]) => {
    const was = one?.get(token)
    return was?.name === look.name && was.about === look.about
  })

/** What a list read from the engine can be known by. `part`: skills only the agent's commands
    name, which stand beside its list. */
export function learn(list: ResourceList, part = false) {
  const kind = list.kind === 'skills' ? 'skill' : 'server'
  const now = new Map<string, Look>()
  // One listed twice is the first of them, as in the menu.
  const add = (pick: Pick) => now.has(pick.token) || now.set(pick.token, lookFor(pick))
  for (const item of list.items) {
    add({ ...item, kind })
    for (const tool of toolsOf(item)) add(tool)
  }
  const place = placeOf(list.kind, { ...list, account: list.account ?? '' })
  const lists = part ? named : read
  const was = lists.get(place)
  // One still coming, or that couldn't be read, doesn't say what there is not.
  const whole = part || (!list.loading && !list.failed)
  if (alike(listed, now) && (!whole || (was?.size === now.size && alike(was, now)))) return
  if (whole) lists.set(place, now)
  for (const [token, look] of now) listed.set(token, look)
  tell()
}

const kindOf = (token: string) => (token[0] === '$' ? 'skills' : 'servers')

/** Whether the list a token would be in was read for a box. */
export const isRead = (token: string, whose: Whose): boolean =>
  (kindOf(token) === 'servers' && !whose.cwd) || read.has(placeOf(kindOf(token), whose))

/**
 * What a token in some words stands for; undefined: nothing known, so it is only words.
 * `whose`: in a box, where a name that its agent or project doesn't have is only words too.
 */
export function lookOf(token: string, whose?: Whose): Look | undefined {
  const anywhere = () => listed.get(token) ?? lately.find((one) => one.token === token)
  if (!whose) return anywhere()
  const kind = kindOf(token)
  // Servers are a project's.
  if (kind === 'servers' && !whose.cwd) return undefined
  const place = placeOf(kind, whose)
  const here = read.get(place)
  const look = here?.get(token) ?? named.get(place)?.get(token)
  if (look || !here) return look ?? anywhere()
  // A server that hasn't started yet doesn't say which tools it has.
  return [...here.keys()].some((one) => token.startsWith(`${one.replace(/"$/, '')}:`))
    ? anywhere()
    : undefined
}

/** The picks in a text, each where it stands. `word`: the token with what a sentence put behind it. */
export function picksIn(
  text: string,
  whose?: Whose,
): { token: string; word: string; at: number; look: Look }[] {
  return tokensIn(text).flatMap(({ token: word, at }) => {
    for (const token of spellings(word)) {
      const look = lookOf(token, whose)
      if (look) return [{ token, word, at, look }]
    }
    return []
  })
}

/** Whether what is typed up to the caret is a whole name and what ends a sentence ("use
    @linear."). A longer name may go on from it, but until it does nothing is looked for. */
export const endsSentence = (typed: string, whose?: Whose): boolean =>
  /[.:]$/.test(typed) && spellings(typed).some((token) => lookOf(token, whose) !== undefined)

/** The picks a sent message names are the ones used last. */
export function used(text: string, whose?: Whose) {
  const now = picksIn(text, whose).map(({ token, look }) => ({ token, ...look }))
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

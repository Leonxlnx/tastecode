/**
 * What the foot of Changes holds, per folder: the commit message, the pull request's and Ship's
 * forms, what runs and what came of it. Its box is drawn only while a chat of that folder is on
 * the card; a commit or push it started goes on without it, and how that ended must be there
 * when the box comes back.
 *
 * What was typed is also kept in the window's storage (`yolren.commit`), for a restart. A
 * drafted message nobody edited is not: another is a click away.
 */
import { useSyncExternalStore } from 'react'
import { perChat, type Stamped } from '../drafts/per-chat'
import type { AskedPullRequest } from './ask'
import type { ShipStep } from './ship'

export type PullRequestText = { title: string; body: string; draft: boolean }

export type ShipText = { name: string; message: string; draft: boolean }

export type ShipRun = ShipText & {
  /** Its message is being drafted. */
  drafting?: boolean
  draftError?: string | null
  /** While it runs: the step it is at, those behind it, and the plan it started with. */
  step?: ShipStep | null
  done?: ShipStep[]
  plan?: { base?: string; into?: string; goal?: string }
}

export type Foot = {
  message: string
  /** The message is a drafted one nobody has edited: the changes it was drafted for. */
  drafted: string | null
  /** The last commit's message: a pull request opened after it starts from it. */
  last: string | null
  /** The pull request's form, while it is up. */
  form: PullRequestText | null
  /** Ship's form, while it is up. */
  ship: ShipRun | null
  busy: 'draft' | 'commit' | 'push' | 'pr' | null
  error: string | null
  done: { text: string; pr?: AskedPullRequest } | null
  /** Grows with each write to the branch: it is read again then. */
  writes: number
}

const EMPTY: Foot = {
  message: '',
  drafted: null,
  last: null,
  form: null,
  ship: null,
  busy: null,
  error: null,
  done: null,
  writes: 0,
}

type Typed = Stamped & Partial<Pick<Foot, 'message' | 'form'>> & { ship?: ShipText }

/** At most this many folders keep what was typed (the oldest go first). */
const MOST = 50

const texts = <K extends string>(raw: unknown, ...names: K[]) => {
  const value = (raw ?? {}) as Record<string, unknown>
  return names.every((name) => typeof value[name] === 'string') &&
    typeof value['draft'] === 'boolean'
    ? (value as Record<K, string> & { draft: boolean })
    : undefined
}

const { read, write } = perChat<Typed>(
  'yolren.commit',
  (raw) => {
    const { message, form, ship, at } = (raw ?? {}) as Record<string, unknown>
    if (typeof at !== 'number') return null
    const kept = { form: texts(form, 'title', 'body'), ship: texts(ship, 'name', 'message') }
    return {
      at,
      ...(typeof message === 'string' ? { message } : {}),
      ...(kept.form ? { form: kept.form } : {}),
      ...(kept.ship ? { ship: kept.ship } : {}),
    }
  },
  MOST,
)

const feet = new Map<string, Foot>()
/** The folders whose `error` or `done` was on screen. */
const seen = new Set<string>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function footOf(path: string): Foot {
  let foot = feet.get(path)
  if (!foot) {
    const { message = '', form = null, ship = null } = read()[path] ?? {}
    feet.set(path, (foot = { ...EMPTY, message, form, ship }))
  }
  return foot
}

export function setFoot(path: string, change: Partial<Foot>) {
  const was = footOf(path)
  const foot = { ...was, ...change }
  feet.set(path, foot)
  if ((foot.error && foot.error !== was.error) || (foot.done && foot.done !== was.done))
    seen.delete(path)
  if (was.message !== foot.message || was.form !== foot.form || was.ship !== foot.ship)
    keep(path, foot)
  for (const listener of listeners) listener()
}

function keep(path: string, { message, drafted, form, ship }: Foot) {
  const all = read()
  const own = drafted === null ? message : ''
  if (own || form || ship)
    all[path] = {
      at: Date.now(),
      ...(own ? { message: own } : {}),
      ...(form ? { form } : {}),
      ...(ship ? { ship: { name: ship.name, message: ship.message, draft: ship.draft } } : {}),
    }
  else if (path in all) delete all[path]
  else return
  write(all)
}

export const useFoot = (path: string) => useSyncExternalStore(subscribe, () => footOf(path))

/** How many boxes a folder has: each window tab whose Changes was opened keeps its own, in front
    or not. */
const drawn = new Map<string, number>()

/** A box of a folder is drawn; returns what to do when it goes. With the folder's last one goes
    how something ended, if it was on screen: it is not said again. What nobody has seen yet
    waits for the next box. */
export function boxDrawn(path: string) {
  drawn.set(path, (drawn.get(path) ?? 0) + 1)
  return () => {
    const left = (drawn.get(path) ?? 1) - 1
    if (left > 0) drawn.set(path, left)
    else drawn.delete(path)
    queueMicrotask(() => {
      if (!drawn.has(path) && seen.delete(path)) setFoot(path, { error: null, done: null })
    })
  }
}

/** The box in front shows how something ended. */
export const resultSeen = (path: string) => void seen.add(path)

/** Whether the folder has a box: a chat of it is on the card. */
export const isDrawn = (path: string) => drawn.has(path)

/** Forgets every folder, as a restart would (for the tests). */
export const forgetFeet = () => {
  feet.clear()
  seen.clear()
}

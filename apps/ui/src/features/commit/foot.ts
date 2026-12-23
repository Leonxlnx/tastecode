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

/** The folders whose box is drawn. */
const drawn = new Set<string>()

/** The box of a folder is drawn; returns what to do when it goes: how something ended has been
    read by then, and is not said again. What ends without a box waits for the next one. */
export function boxDrawn(path: string) {
  drawn.add(path)
  return () => {
    drawn.delete(path)
    queueMicrotask(() => {
      if (!drawn.has(path)) setFoot(path, { error: null, done: null })
    })
  }
}

/** Whether the folder's box is on screen now. */
export const isDrawn = (path: string) => drawn.has(path)

/** Forgets every folder, as a restart would (for the tests). */
export const forgetFeet = () => feet.clear()

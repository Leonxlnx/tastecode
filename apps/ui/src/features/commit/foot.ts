/**
 * What the foot of Changes holds, per folder: the commit message, the pull request's and Ship's
 * forms, what runs and what came of it. Its box is drawn only while a chat of that folder is on
 * the card; a commit or push it started goes on without it, and how that ended must be there
 * when the box comes back.
 *
 * What was typed is also kept in the window's storage (`yolren.commit`), for a restart. A
 * drafted message nobody edited is not: another is a click away.
 */
import type { LeftOutHunks } from '@yolren/contracts'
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

/** Left-out hunks' ids (the chat's review names them) by the file they are in. */
export type LeftParts = Readonly<Record<string, readonly string[]>>

/** What Undo brings back: the message typed before it was drafted anew, or, with `commit`, the
    commit's changes with the message and the choice of files it was made from. */
export type Undo = {
  message: string
  commit?: string
  out?: readonly string[]
  parts?: LeftParts
}

export type Foot = {
  message: string
  /** The changed files left out of the next commit, by the names Changes has them. */
  out: readonly string[]
  /** The hunks left out of files that are in it otherwise, by file. */
  parts: LeftParts
  /** The message is a drafted one nobody has edited: the changes it was drafted for. */
  drafted: string | null
  /** The last commit's message: a pull request opened after it starts from it. */
  last: string | null
  /** The pull request's form, while it is up. */
  form: PullRequestText | null
  /** Ship's form, while it is up. */
  ship: ShipRun | null
  busy: 'draft' | 'commit' | 'push' | 'pr' | 'branch' | 'undo' | null
  error: string | null
  done: { text: string; pr?: AskedPullRequest; undo?: Undo } | null
  /** Grows with each write to the branch: it is read again then. */
  writes: number
}

const NONE_OUT: readonly string[] = []
const NO_PARTS: LeftParts = {}
const EMPTY: Foot = {
  message: '',
  out: NONE_OUT,
  parts: NO_PARTS,
  drafted: null,
  last: null,
  form: null,
  ship: null,
  busy: null,
  error: null,
  done: null,
  writes: 0,
}

type Typed = Stamped &
  Partial<Pick<Foot, 'message' | 'form' | 'out' | 'parts'>> & { ship?: ShipText }

/** At most this many folders keep what was typed (the oldest go first). */
const MOST = 50

const texts = <K extends string>(raw: unknown, ...names: K[]) => {
  const value = (raw ?? {}) as Record<string, unknown>
  return names.every((name) => typeof value[name] === 'string') &&
    typeof value['draft'] === 'boolean'
    ? (value as Record<K, string> & { draft: boolean })
    : undefined
}

/** What storage has as left-out hunks, without what isn't one. */
function partsFrom(raw: unknown): LeftParts {
  const names = (value: unknown): value is string[] =>
    Array.isArray(value) && value.length > 0 && value.every((one) => typeof one === 'string')
  const entries = Object.entries((raw ?? {}) as Record<string, unknown>)
  return Object.fromEntries(entries.flatMap(([file, ids]) => (names(ids) ? [[file, ids]] : [])))
}

const { read, write } = perChat<Typed>(
  'yolren.commit',
  (raw) => {
    const { message, form, ship, out, parts: rawParts, at } = (raw ?? {}) as Record<string, unknown>
    if (typeof at !== 'number') return null
    const names = Array.isArray(out) ? out.filter((one) => typeof one === 'string') : []
    const parts = partsFrom(rawParts)
    const kept = { form: texts(form, 'title', 'body'), ship: texts(ship, 'name', 'message') }
    return {
      at,
      ...(typeof message === 'string' ? { message } : {}),
      ...(names.length > 0 ? { out: names } : {}),
      ...(Object.keys(parts).length > 0 ? { parts } : {}),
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
    const {
      message = '',
      form = null,
      ship = null,
      out = NONE_OUT,
      parts = NO_PARTS,
    } = read()[path] ?? {}
    feet.set(path, (foot = { ...EMPTY, message, form, ship, out, parts }))
  }
  return foot
}

export function setFoot(path: string, change: Partial<Foot>) {
  const was = footOf(path)
  const foot = { ...was, ...change }
  feet.set(path, foot)
  if ((foot.error && foot.error !== was.error) || (foot.done && foot.done !== was.done))
    seen.delete(path)
  if (
    was.message !== foot.message ||
    was.form !== foot.form ||
    was.ship !== foot.ship ||
    was.out !== foot.out ||
    was.parts !== foot.parts
  )
    keep(path, foot)
  for (const listener of listeners) listener()
}

function keep(path: string, { message, drafted, form, ship, out, parts }: Foot) {
  const all = read()
  const own = drafted === null ? message : ''
  const inPart = Object.keys(parts).length > 0
  if (own || form || ship || out.length > 0 || inPart)
    all[path] = {
      at: Date.now(),
      ...(own ? { message: own } : {}),
      ...(out.length > 0 ? { out } : {}),
      ...(inPart ? { parts } : {}),
      ...(form ? { form } : {}),
      ...(ship ? { ship: { name: ship.name, message: ship.message, draft: ship.draft } } : {}),
    }
  else if (path in all) delete all[path]
  else return
  write(all)
}

export const useFoot = (path: string) => useSyncExternalStore(subscribe, () => footOf(path))

/** The files left out of a folder's next commit, without its other news (each typed letter). */
export const useLeftOut = (path: string | null) =>
  useSyncExternalStore(subscribe, () => (path === null ? NONE_OUT : footOf(path).out))

/** The hunks left out of files that go into a folder's next commit. */
export const useLeftParts = (path: string | null) =>
  useSyncExternalStore(subscribe, () => (path === null ? NO_PARTS : footOf(path).parts))

const withPart = (parts: LeftParts, file: string, left: readonly string[]): LeftParts => {
  if (left.length === 0 && !(file in parts)) return parts
  const { [file]: _was, ...rest } = parts
  return left.length > 0 ? { ...rest, [file]: left } : rest
}

/** Puts files into a folder's next commit, or leaves them out: whole, either way. */
export function choose(path: string, files: readonly string[], on: boolean) {
  const named = new Set(files)
  const rest = footOf(path).out.filter((one) => !named.has(one))
  let { parts } = footOf(path)
  for (const file of named) parts = withPart(parts, file, [])
  setFoot(path, { out: on ? rest : [...rest, ...named], parts })
}

/** Puts one hunk of a file into the next commit, or leaves it out. `hunks`: all of the file's.
    A file with none left is left out itself. */
export function chooseHunk(
  path: string,
  file: string,
  hunks: readonly string[],
  hunk: string,
  on: boolean,
) {
  const { out, parts } = footOf(path)
  const was = new Set(out.includes(file) ? hunks : parts[file])
  if (on) was.delete(hunk)
  else was.add(hunk)
  const left = hunks.filter((one) => was.has(one))
  if (left.length === hunks.length) return choose(path, [file], false)
  setFoot(path, {
    out: out.includes(file) ? out.filter((one) => one !== file) : out,
    parts: withPart(parts, file, left),
  })
}

/** A file was read again: a hunk that isn't in it any more is not left out of it. */
export function keepHunks(path: string, file: string, hunks: readonly string[]) {
  const { parts } = footOf(path)
  const left = parts[file]?.filter((one) => hunks.includes(one))
  if (left && left.length !== parts[file]!.length)
    setFoot(path, { parts: withPart(parts, file, left) })
}

/** What a commit takes when it isn't everything. */
export type Chosen = { files: string[]; without?: LeftOutHunks[] }

/** What a commit of the chosen files names: a renamed one by both its names. Undefined: all of
    every file is chosen, and the commit takes all there is. */
export function chosenOf(
  files: readonly { file: string; from?: string | undefined }[],
  out: readonly string[],
  parts: LeftParts = NO_PARTS,
): Chosen | undefined {
  const left = new Set(out)
  const chosen = files.filter((one) => !left.has(one.file))
  const without = chosen.flatMap(({ file }) =>
    parts[file] ? [{ path: file, hunks: [...parts[file]] }] : [],
  )
  if (chosen.length === files.length && without.length === 0) return undefined
  return {
    files: chosen.flatMap((one) => (one.from ? [one.from, one.file] : [one.file])),
    ...(without.length > 0 ? { without } : {}),
  }
}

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

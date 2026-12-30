import { readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  isRollout,
  packedPath,
  plainPath,
  UnreadableRollout,
  withoutTwins,
} from './compressed-rollout.js'
import { object } from './history-values.js'
import {
  copyRollout,
  forgetEnds,
  holdsTurnEnd,
  rolloutBytes,
  savedEnd,
  sessionMeta,
  sharedBytes,
  type SavedEnd,
} from './rollout-copy.js'

const ROLLOUT_FOLDERS = ['sessions', 'archived_sessions']
/** Forks of forks, as far as a copy follows them. */
const MAX_LINEAGE = 32

/** How long a move waits for Codex to save the end of the conversation. */
export const CODEX_SAVE_WAIT_MS = 10_000
const FIRST_LOOK_MS = 50
const LAST_LOOK_MS = 500

export type CodexCopyOptions = {
  /** The turn the copy has to hold the end of, as `CodexAdapter.savedThrough` names it. */
  through?: string | undefined
  /** How long to wait for that end. */
  waitMs?: number | undefined
}

/** A thread that can be forked in the home it was copied to. */
export type CarriedThread = {
  /** The thread and the threads it descends from, each before what it descends from. */
  lineage: string[]
  /** Takes back every copy the home did not hold before, when the fork did not succeed. */
  remove: () => Promise<void>
}

/**
 * Copies a saved thread's rollout from one Codex home into another, at the
 * same place under it, so the Codex running in `to` can resume or fork the
 * thread. Codex 0.163 saves a fork as a reference to the thread it was forked
 * from, so those threads' rollouts come along.
 *
 * A copy that lacked part of the conversation would go on without anyone
 * noticing, so this rejects, before it writes anything, whatever it cannot be
 * sure of: an end Codex has not saved yet (`through`), a header it cannot
 * read, a thread in several files (0.166 saves an edited chat like that), or a
 * rollout in `to` that holds something else. There only the beginning of a
 * carried rollout is ever replaced, so nothing that home has is lost.
 *
 * Resolves undefined when `from` lacks one of the rollouts.
 */
export function copyCodexThread(
  ...asked: Parameters<typeof copyThread>
): Promise<CarriedThread | undefined> {
  return copyThread(...asked).finally(forgetEnds)
}

async function copyThread(
  threadId: string,
  from: string,
  to: string,
  { through, waitMs = CODEX_SAVE_WAIT_MS }: CodexCopyOptions = {},
): Promise<CarriedThread | undefined> {
  const source = path.resolve(from)
  const target = path.resolve(to)
  if (through !== undefined) await turnSaved(source, threadId, through, waitMs)
  const saved = await savedRollouts(source)
  if (source === target) {
    const lineage = await lineageInPlace(saved, threadId)
    return lineage && { lineage, remove: async () => undefined }
  }
  const needs = await neededRollouts(saved, threadId)
  if (!needs) return undefined
  // By their plain names, whichever form they get there.
  const copies = needs.map(({ file }) => plainPath(path.join(target, path.relative(source, file))))
  return inTurn(target, async () => {
    const held = await savedRollouts(target)
    // All is decided before anything is written.
    const steps: Array<{ file: string; copy: string; end: SavedEnd; adds: boolean }> = []
    for (const [index, need] of needs.entries()) {
      const copy = copies[index]!
      const end = await savedEnd(need.file)
      const step = await stepFor(need, end, copy, rolloutsOf(held, need.threadId), index === 0)
      if (step !== 'keep') steps.push({ file: need.file, copy, end, adds: step === 'add' })
    }
    for (const copy of copies) use(copy)
    const remove = () => inTurn(target, () => release(copies))
    try {
      // What a thread descends from first: Codex never meets one whose beginning is missing.
      for (const { file, copy, end, adds } of steps.reverse()) {
        await copyRollout(file, copy, end)
        if (adds) added.add(copy)
      }
    } catch (error) {
      await release(copies)
      throw error
    }
    return { lineage: needs.map((need) => need.threadId), remove }
  })
}

/**
 * Copies this process added to a home, and by how many carries each rollout is used. Chats that
 * descend from one thread share its rollout: one whose fork fails must not take it from another.
 */
const added = new Set<string>()
const users = new Map<string, number>()

function use(copy: string): void {
  users.set(copy, (users.get(copy) ?? 0) + 1)
}

async function release(copies: readonly string[]): Promise<void> {
  for (const copy of copies) {
    const left = (users.get(copy) ?? 1) - 1
    if (left > 0) {
      users.set(copy, left)
      continue
    }
    users.delete(copy)
    // Codex may hold it open a moment longer; Windows refuses to delete it until then.
    if (!added.delete(copy)) continue
    // Codex can have unpacked it there.
    for (const form of [copy, packedPath(copy)])
      await rm(form, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}

const turns = new Map<string, Promise<unknown>>()

/** Runs one change to a home after another, so none decides on files another is about to move. */
function inTurn<Result>(home: string, change: () => Promise<Result>): Promise<Result> {
  const result = (turns.get(home) ?? Promise.resolve()).then(change)
  const settled = result.catch(() => undefined)
  turns.set(home, settled)
  void settled.then(() => {
    if (turns.get(home) === settled) turns.delete(home)
  })
  return result
}

/**
 * Codex reports a turn's end before its rollout holds it, on a busy computer seconds before.
 * Resolves once it does.
 */
async function turnSaved(
  home: string,
  threadId: string,
  turnId: string,
  waitMs: number,
): Promise<void> {
  const deadline = performance.now() + waitMs
  let files: string[] = []
  for (let pause = FIRST_LOOK_MS; ; pause = Math.min(pause * 2, LAST_LOOK_MS)) {
    if (files.length === 0) {
      const { plain, edited } = rolloutsOf(await savedRollouts(home), threadId)
      files = [...plain, ...edited]
    }
    for (const file of files) {
      const ended = await holdsTurnEnd(file, turnId).catch((error: unknown) => {
        // Waiting does not make a damaged file whole.
        if (error instanceof UnreadableRollout) throw error
        return false
      })
      if (ended) return
    }
    const left = deadline - performance.now()
    if (left <= 0) throw new Error('Codex has not saved the end of the conversation.')
    await delay(Math.min(pause, left))
  }
}

/** Every rollout in a Codex home. */
async function savedRollouts(home: string): Promise<string[]> {
  const walk = async (directory: string): Promise<string[]> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    const found = await Promise.all(
      withoutTwins(entries, ({ name }) => name).map((entry) => {
        const at = path.join(directory, entry.name)
        if (entry.isDirectory()) return walk(at)
        const rollout = entry.isFile() && entry.name.startsWith('rollout-') && isRollout(entry.name)
        return rollout ? [at] : []
      }),
    )
    return found.flat()
  }
  return (await Promise.all(ROLLOUT_FOLDERS.map((name) => walk(path.join(home, name))))).flat()
}

type ThreadRollouts = {
  /** `rollout-<time>-<thread>.jsonl` */
  plain: string[]
  /** `rollout-<time>-<thread>_<rollout>.jsonl`: Codex 0.166 goes on in one after an edit. */
  edited: string[]
}

function rolloutsOf(rollouts: readonly string[], threadId: string): ThreadRollouts {
  return {
    plain: rollouts.filter((file) => plainPath(file).endsWith(`-${threadId}.jsonl`)),
    edited: rollouts.filter((file) => path.basename(file).includes(`-${threadId}_`)),
  }
}

/** What a rollout goes on from, as its header names it. */
type Origin = { forkedFrom?: string; base?: { rolloutId: string; bytes?: number } }

async function originOf(rollout: string): Promise<Origin | undefined> {
  const meta = await sessionMeta(rollout)
  if (!meta) return undefined
  const { forked_from_id: forkedFrom, history_base: base } = meta
  const { thread_id: rolloutId, end_byte_offset: bytes } = object(base)
  return {
    ...(typeof forkedFrom === 'string' && forkedFrom ? { forkedFrom } : {}),
    ...(typeof rolloutId === 'string' && rolloutId
      ? {
          base: {
            rolloutId,
            ...(typeof bytes === 'number' && Number.isInteger(bytes) && bytes >= 0
              ? { bytes }
              : {}),
          },
        }
      : {}),
  }
}

/**
 * A thread and what it descends from where they were saved. Codex finds its own files there, so
 * this only makes sure that none is gone: a fork whose parent is has lost its earlier turns.
 */
async function lineageInPlace(
  saved: readonly string[],
  threadId: string,
): Promise<string[] | undefined> {
  const lineage: string[] = []
  const next = [threadId]
  for (let id = next.shift(); id !== undefined; id = next.shift()) {
    if (lineage.includes(id)) continue
    const { plain, edited } = rolloutsOf(saved, id)
    const files = [...plain, ...edited]
    if (files.length === 0) return undefined
    lineage.push(id)
    for (const file of files) {
      const parent = (await originOf(file))?.forkedFrom
      if (parent !== undefined) next.push(parent)
    }
  }
  return lineage
}

type NeededRollout = {
  threadId: string
  file: string
  /** How much of it the threads that descend from it read; absent when one may read all of it. */
  bytes?: number
}

/** The rollouts a copy of the thread needs, the thread's own first. */
async function neededRollouts(
  saved: readonly string[],
  threadId: string,
): Promise<NeededRollout[] | undefined> {
  const found = new Map<string, NeededRollout>()
  const origins = new Map<string, Origin>()
  const next: Array<{ id: string; bytes?: number }> = [{ id: threadId }]
  for (let step = next.shift(); step; step = next.shift()) {
    const { id, bytes } = step
    const { plain, edited } = rolloutsOf(saved, id)
    const elsewhere = saved.some((file) => plainPath(file).endsWith(`_${id}.jsonl`))
    if (plain.length === 0 && edited.length === 0 && !elsewhere) return undefined
    // Which of its files Codex goes on from is not known here, unless a header names one.
    const [file] = plain
    if (!file || plain.length > 1 || (edited.length > 0 && bytes === undefined))
      throw new Error('Codex saved this conversation in several files, which cannot be carried on.')
    const known = found.get(id)
    if (known) {
      if (bytes === undefined) delete known.bytes
      else if (known.bytes !== undefined) known.bytes = Math.max(known.bytes, bytes)
      continue
    }
    if (found.size === MAX_LINEAGE)
      throw new Error('This conversation was continued too many times to carry on.')
    const origin = await originOf(file)
    if (!origin) throw new Error('The beginning of the saved conversation cannot be read.')
    found.set(id, { threadId: id, file, ...(bytes === undefined ? {} : { bytes }) })
    origins.set(id, origin)
    const { forkedFrom, base } = origin
    if (base)
      next.push({
        id: base.rolloutId,
        ...(base.bytes === undefined ? {} : { bytes: base.bytes }),
      })
    if (forkedFrom !== undefined && forkedFrom !== base?.rolloutId) next.push({ id: forkedFrom })
  }
  return nearestFirst(threadId, origins).flatMap((id) => found.get(id) ?? [])
}

/** Orders threads so that each comes before every one it descends from. */
function nearestFirst(threadId: string, origins: ReadonlyMap<string, Origin>): string[] {
  const seen = new Set<string>()
  const farthestFirst: string[] = []
  const visit = (id: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    const { base, forkedFrom } = origins.get(id) ?? {}
    if (base) visit(base.rolloutId)
    if (forkedFrom !== undefined) visit(forkedFrom)
    farthestFirst.push(id)
  }
  visit(threadId)
  return farthestFirst.reverse()
}

/**
 * What to do about a rollout in the home the thread is carried to. One already there is kept
 * where it holds what is needed, and replaced where the carried one only adds to it. Anything
 * else is another conversation under the same id: neither can stand in for the other.
 */
async function stepFor(
  need: NeededRollout,
  end: SavedEnd,
  copy: string,
  held: ThreadRollouts,
  own: boolean,
): Promise<'add' | 'replace' | 'keep'> {
  // A copy ends the last record with a line feed.
  const carried = end.bytes + (end.closed ? 0 : 1)
  if (need.bytes !== undefined && need.bytes > carried)
    throw new Error('The saved conversation lacks turns it was continued from.')
  const inSeveralFiles = held.edited.length > 0 && need.bytes === undefined
  if (held.plain.length === 0 && !inSeveralFiles) return 'add'
  const [there] = held.plain
  if (there && held.plain.length === 1 && plainPath(there) === copy && !inSeveralFiles) {
    const size = await rolloutBytes(there)
    const shared = await sharedBytes(need.file, there, Math.min(end.bytes, size))
    if (need.bytes !== undefined && shared >= need.bytes) return 'keep'
    if (shared === end.bytes && size === carried) return 'keep'
    if (shared === size) return 'replace'
    // The other home went on from it. What descends from it reads the part both have.
    if (shared === end.bytes && !own) return 'keep'
  }
  throw new Error('This account already holds another version of the conversation.')
}

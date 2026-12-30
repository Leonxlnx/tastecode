/**
 * What every new chat starts on, where you said so (Settings › General › New chats): a model, an
 * effort, permissions, and whether it works in the folder itself or in a worktree. Each is left to
 * the last pick until it is chosen, as it always was. A chosen one holds for the box of every new
 * chat and for the chats Pull requests starts, whatever was picked in another chat since; what is
 * picked in a box counts for that chat, and goes on being kept as the last one.
 *
 * What starts chats by rules of its own keeps them: side chats, schedules, the Files editor, Ship;
 * what stands over New chat's box is asked of this model until another one is chosen there
 * (features/home/who.ts). Kept on this computer for all its windows; the server's defaults follow
 * (choices.ts), so a phone's new chat starts on them too, but for the worktree, which they have
 * no word for.
 */
import type { ChatMode, ChatSetup } from '@yolren/contracts'
import { useSyncExternalStore } from 'react'
import { agentsNow } from '../../agents'
import { loadChoices, newSetup } from '../../chat/outgoing'
import { sameSource } from '../../engine/core/sources'
import { sameModel } from '../../listed-as'
import { lastChatModel, modelKey, parseModelKey, startModel, usable } from '../../models'
import type { WorkspaceId } from '../../places'

/** Absent: as the last chat's (a chat works in the folder itself). */
export type Fixed = {
  /** The picker's key; `name`: what it was called, for when no agent lists it. */
  model?: { key: string; name: string }
  effort?: string
  mode?: ChatMode
  place?: WorkspaceId
}

const KEY = 'yolren.chat.starts'
const MODES = ['ask', 'auto', 'review', 'full']

function parse(raw: string | null): Fixed {
  try {
    const saved = JSON.parse(raw ?? 'null') as Record<string, unknown> | null
    if (!saved || typeof saved !== 'object') return {}
    const { model, effort, mode, place } = saved
    const { key, name } = (model ?? {}) as Record<string, unknown>
    return {
      ...(typeof key === 'string' && parseModelKey(key)
        ? { model: { key, name: typeof name === 'string' ? name : '' } }
        : {}),
      ...(typeof effort === 'string' && effort ? { effort } : {}),
      ...(MODES.includes(mode as string) ? { mode: mode as ChatMode } : {}),
      ...(place === 'worktree' ? { place } : {}),
    }
  } catch {
    return {}
  }
}

// One object for as long as nothing changes, whoever asks.
let held: { raw: string | null; fixed: Fixed } | undefined

export function fixedNow(): Fixed {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(KEY)
  } catch {}
  if (!held || held.raw !== raw) held = { raw, fixed: parse(raw) }
  return held.fixed
}

const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === null) tell()
  })

/** Told when one is chosen or left to the last pick again, here or in another window. */
export function onFixed(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useFixed = () => useSyncExternalStore(onFixed, fixedNow)

/** Chooses some; undefined leaves one to the last pick again. */
export function setFixed(change: { [K in keyof Fixed]: Fixed[K] | undefined }) {
  const next = { ...fixedNow(), ...change }
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
    // As the opened projects are (places.ts): the browser writes to the disk when it likes.
    ;(globalThis as { harness?: { keepStorage?: () => void } }).harness?.keepStorage?.()
  } catch {}
  tell()
}

type Agents = ReturnType<typeof agentsNow>

/**
 * How the chosen model stands: `id`, the picker's key for it now; `waiting` while its agent may
 * still answer; `gone` when none that can run lists it (signed out, removed, hidden from the
 * picker), and new chats start on the last one used. Null: none is chosen.
 */
export function chosenModel(
  fixed = fixedNow(),
  { agents, known, complete }: Agents = agentsNow(),
): { id: string } | 'waiting' | 'gone' | null {
  const named = fixed.model ? parseModelKey(fixed.model.key) : null
  if (!named) return null
  const is = (id: string) => id === named.agent || sameSource(id, named.agent)
  const own = usable(agents, known, complete).find((one) => is(one.id))
  const model =
    own &&
    sameModel(
      own.models.map(({ model: id, name }) => ({ id, name })),
      named.model,
    )
  if (own && model) return { id: modelKey(own.id, model.id) }
  const listing = agents.find((one) => is(one.id))?.modelsState === 'loading'
  return !known || !complete || listing ? 'waiting' : 'gone'
}

/** The model a new chat's box starts on: the chosen one, else as models.ts has it (`startModel`).
    None ('') while the chosen one's agent may still answer: never another for a moment. */
export function startOn(roster: Agents = agentsNow(), fixed = fixedNow()): string {
  const chosen = chosenModel(fixed, roster)
  if (chosen && typeof chosen === 'object') return chosen.id
  return chosen === 'waiting' && !(roster.known && roster.complete) ? '' : startModel(roster)
}

/** The effort, permissions and questions a new chat starts with. */
export function startChoices(fixed = fixedNow()): ReturnType<typeof loadChoices> {
  const last = loadChoices()
  return { ...last, effort: fixed.effort ?? last.effort, mode: fixed.mode ?? last.mode }
}

/** The whole setup of a new chat that is started without a box of its own (a pull request's). */
export function startSetup(): ChatSetup {
  const chosen = chosenModel()
  return newSetup(
    chosen && typeof chosen === 'object' ? chosen.id : lastChatModel(),
    startChoices(),
  )
}

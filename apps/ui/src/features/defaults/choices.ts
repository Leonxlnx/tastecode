/**
 * A new chat's starting choices from the server's composer defaults (engine/agents/defaults.ts),
 * for a window that has chosen nothing yet: the first launch after an upgrade from 0.5.1, whose
 * own choices for a new chat lived in the classic client's storage. The model is kept as
 * the chat box's last (models.ts: what a new box starts on), the effort and permissions into the
 * box's saved choices (chat/outgoing.ts), a fast service tier turns the picker's Fast switch on
 * (features/agentset/fast.tsx). A new chat's box that is already open takes them up as they
 * arrive (`onChoicesSeeded`).
 *
 * After that both ends keep one choice: what is picked here goes to the server (`shareChoices`),
 * and what a phone picks comes back as a change. The last pick wins wherever it was made, also
 * one made while this window was closed. Only what is chosen for every new chat (fixed.ts) holds
 * against it: a phone's pick is kept as the last one, and the phone hears what its next new chat
 * starts on.
 */
import type { ChatMode } from '@yolren/contracts'
import { loadChoices, newSetup, runs, saveChoices } from '../../chat/outgoing'
import {
  defaultsKey,
  onComposerDefaults,
  shareComposerDefaults,
  type ComposerDefaults,
} from '../../engine/agents/defaults'
import { parseSourceId, sourceId } from '../../engine/core/sources'
import { lastChatModel, modelKey, parseModelKey, rememberChatModel, startModel } from '../../models'
import { fastTierOf, isFast, onFast, setFast } from '../agentset/fast'
import { chosenModel, fixedNow, onFixed, startChoices } from './fixed'

/** What the defaults give a new chat's box: the picker's key for the model, its effort and
    its permissions. */
export type Seeded = { model: string; effort?: string; mode: ChatMode; fast: boolean }

/** The same as an open box takes it up: no model where the one chosen for every new chat holds,
    which the box starts on by itself. */
export type Heard = Omit<Seeded, 'model'> & { model?: string }

/** Where the window keeps its own choices for a new chat (models.ts `RECENT_KEY`, outgoing.ts
    `KEY`, fast.tsx `KEY`). */
const OWN_KEYS = ['yolren.models.recent', 'yolren.chat.setup', 'yolren.models.fast']

const MODES: Record<ComposerDefaults['approval'], ChatMode> = {
  ask: 'ask',
  auto: 'auto',
  'auto-review': 'review',
  full: 'full',
}

const APPROVALS: Record<ChatMode, ComposerDefaults['approval']> = {
  ask: 'ask',
  auto: 'auto',
  review: 'auto-review',
  full: 'full',
}

/** What this window and the server last agreed on. */
const SHARED_KEY = 'yolren.defaults.shared'

const agreed = (defaults: ComposerDefaults) => {
  try {
    localStorage.setItem(SHARED_KEY, defaultsKey(defaults))
  } catch {}
}

/** Whether the server's changed since: a phone picked something while the window was closed. */
function changedAway(defaults: ComposerDefaults): boolean {
  try {
    const last = localStorage.getItem(SHARED_KEY)
    return last !== null && last !== defaultsKey(defaults)
  } catch {
    return false
  }
}

/** Whether the window has kept no choice of its own for a new chat. */
export function choseNothing(): boolean {
  try {
    return OWN_KEYS.every((key) => localStorage.getItem(key) === null)
  } catch {
    return false
  }
}

/** The defaults as the chat box names them. */
export function seededOf(defaults: ComposerDefaults): Seeded {
  const source = sourceId({
    provider: defaults.provider,
    ...(defaults.agent ? { agent: defaults.agent } : {}),
    ...(defaults.connectionId ? { connectionId: defaults.connectionId } : {}),
  })
  const tier = defaults.serviceTier?.toLowerCase()
  return {
    model: modelKey(source, defaults.model ?? ''),
    ...(defaults.effort ? { effort: defaults.effort } : {}),
    mode: MODES[defaults.approval] ?? 'ask',
    fast: tier === 'priority' || tier === 'fast',
  }
}

/** Keeps the defaults as the window's choices if it has none; what was kept, or null. */
export function seedChoices(defaults: ComposerDefaults): Seeded | null {
  if (!choseNothing()) return null
  return applyChoices(defaults)
}

let applying = false

function applyChoices(defaults: ComposerDefaults): Seeded {
  const seeded = seededOf(defaults)
  applying = true
  rememberChatModel(seeded.model)
  const now = loadChoices()
  saveChoices({ ...now, effort: seeded.effort ?? now.effort, mode: seeded.mode })
  setFast(seeded.fast)
  applying = false
  agreed(defaults)
  return seeded
}

const holds = () => Object.keys(fixedNow()).length > 0

/** The model of the next new chat, by the picker's key: the one chosen for them all, also while
    its agent may still answer; else the last one picked. */
function nextModel(): string | undefined {
  const fixed = fixedNow()
  const chosen = chosenModel(fixed)
  if (chosen === 'waiting') return fixed.model?.key
  if (chosen && chosen !== 'gone') return chosen.id
  return lastChatModel() ?? (holds() ? startModel() : undefined)
}

/** The window's own choices as the server keeps them; null while no model was picked. */
export function ownDefaults(): ComposerDefaults | null {
  const kept = nextModel()
  const named = kept ? parseModelKey(kept) : null
  const source = named ? parseSourceId(named.agent) : undefined
  if (!kept || !named || !source) return null
  const choices = startChoices()
  const { effort, mode } = choices
  // At the level its model has, once its agent has said which those are.
  const level = runs(kept) ? newSetup(kept, choices).effort : effort
  const tier = isFast() ? fastTierOf(kept)?.id : undefined
  return {
    ...source,
    ...(named.model ? { model: named.model } : {}),
    ...(level ? { effort: level } : {}),
    ...(tier ? { serviceTier: tier } : {}),
    approval: APPROVALS[mode],
  }
}

/** Something was picked in a chat's box: the next new chat starts on it, on a phone too. */
export function shareChoices(): void {
  const own = applying ? null : ownDefaults()
  if (!own) return
  agreed(own)
  shareComposerDefaults(own)
}

const listeners = new Set<(heard: Heard) => void>()

/** Told when the defaults were kept, for a new chat's box that is open already. */
export function onChoicesSeeded(listener: (heard: Heard) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** What was kept, with what is chosen for every new chat in its place. */
function heardOf(seeded: Seeded): Heard {
  const fixed = fixedNow()
  const { model, ...rest } = seeded
  const chosen = chosenModel(fixed)
  return {
    ...rest,
    ...(chosen === null || chosen === 'gone' ? { model } : {}),
    ...(fixed.effort ? { effort: fixed.effort } : {}),
    ...(fixed.mode ? { mode: fixed.mode } : {}),
  }
}

/** A pick is answered once in this long: another computer that has a choice of its own for every
    new chat answers in its turn, and the two would go on for ever. */
const ANSWER_MS = 30_000
const answered = new Map<string, number>()

/** Another device picked something else than what is chosen here for every new chat: its next new
    chat starts on that too. */
function holdAgainst(theirs: ComposerDefaults) {
  const own = holds() ? ownDefaults() : null
  const key = defaultsKey(theirs)
  if (!own || defaultsKey(own) === key) return
  const now = Date.now()
  if (now - (answered.get(key) ?? -ANSWER_MS) < ANSWER_MS) return
  answered.set(key, now)
  shareChoices()
}

onComposerDefaults((defaults, changed) => {
  const seeded =
    defaults && (changed || changedAway(defaults))
      ? applyChoices(defaults)
      : defaults && seedChoices(defaults)
  if (defaults && seeded) {
    const heard = heardOf(seeded)
    for (const listener of listeners) listener(heard)
    holdAgainst(defaults)
  } else shareChoices()
})
onFast(shareChoices)
onFixed(shareChoices)

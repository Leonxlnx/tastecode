/**
 * A new chat's starting choices from the server's composer defaults (engine/agents/defaults.ts),
 * for a window that has chosen nothing yet: the first launch after an upgrade from 0.5.1, whose
 * own choices for a new chat lived in the classic client's storage. The model is kept as
 * the chat box's last (models.ts: what a new box starts on), the effort and permissions into the
 * box's saved choices (chat/outgoing.ts), a fast service tier turns the picker's Fast switch on
 * (features/agentset/fast.tsx). Once anything is kept the window's own choices win, so this
 * happens at most once; a new chat's box that is already open takes them up as they arrive
 * (`onChoicesSeeded`).
 */
import type { ChatMode } from '@yolren/contracts'
import { loadChoices, saveChoices } from '../../chat/outgoing'
import { onComposerDefaults, type ComposerDefaults } from '../../engine/agents/defaults'
import { sourceId } from '../../engine/core/sources'
import { modelKey, rememberChatModel } from '../../models'
import { setFast } from '../agentset/fast'

/** What the defaults give a new chat's box: the picker's key for the model, its effort and
    its permissions. */
export type Seeded = { model: string; effort?: string; mode: ChatMode; fast: boolean }

/** Where the window keeps its own choices for a new chat (models.ts `RECENT_KEY`, outgoing.ts
    `KEY`, fast.tsx `KEY`). */
const OWN_KEYS = ['yolren.models.recent', 'yolren.chat.setup', 'yolren.models.fast']

const MODES: Record<ComposerDefaults['approval'], ChatMode> = {
  ask: 'ask',
  auto: 'auto',
  'auto-review': 'review',
  full: 'full',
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
  const seeded = seededOf(defaults)
  rememberChatModel(seeded.model)
  const now = loadChoices()
  saveChoices({ effort: seeded.effort ?? now.effort, mode: seeded.mode, questions: now.questions })
  if (seeded.fast) setFast(true)
  return seeded
}

const listeners = new Set<(seeded: Seeded) => void>()

/** Told when the defaults were kept, for a new chat's box that is open already. */
export function onChoicesSeeded(listener: (seeded: Seeded) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

onComposerDefaults((defaults) => {
  const seeded = seedChoices(defaults)
  if (seeded) for (const listener of listeners) listener(seeded)
})

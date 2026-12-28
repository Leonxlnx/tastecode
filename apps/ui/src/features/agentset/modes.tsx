/**
 * A mode the model in use offers beside its effort, such as Claude Code's Ultracode: a tier the
 * agent declares on the model that is not its fast tier (fast.tsx keeps that one in the model
 * picker's tray). It is a switch of its own inside the effort control, never one more level: the level
 * stays as chosen and each message goes on the mode's tier while the switch is on and the model
 * declares it. One choice per mode for every model, kept on this computer, like Fast. Shared
 * code knows the mode only by what the agent declared: its id, its name and its description.
 *
 * An effort that is a way of working rather than a level (Persistent) is the same switch in the
 * same place (`useEffortScale`). It is the chat's effort while on, so it belongs to the chat.
 */
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { AgentTier } from '@yolren/contracts'
import { agentsNow } from '../../agents'
import {
  carryEffort,
  effortName,
  isEffortMode,
  keepLevelUnder,
  levelsOf,
  levelUnder,
  onLevelUnder,
  parseModelKey,
  type Model,
} from '../../models'

const KEY = 'yolren.models.modes'
const listeners = new Set<() => void>()

/** A tier the picker's Fast switch covers. */
export const isFastTier = (tier: AgentTier) =>
  ['priority', 'fast'].includes(tier.id.toLowerCase()) || tier.name.toLowerCase() === 'fast'

function read(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

let modes = read()

// Flipped in another window: it's the same choice here.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY && event.key !== null) return
    modes = read()
    for (const listener of listeners) listener()
  })

export function setMode(id: string, on: boolean) {
  const next = new Set(modes)
  if (on) next.add(id)
  else next.delete(id)
  modes = next
  try {
    localStorage.setItem(KEY, JSON.stringify([...next]))
  } catch {
    // Not kept: it lasts until the window closes.
  }
  for (const listener of listeners) listener()
}

export const useModes = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => modes,
  )

/** The mode a model offers beside its effort, by the picker's key for it, if it declares one. */
export function modeTierOf(key: string): AgentTier | undefined {
  const named = parseModelKey(key)
  if (!named) return undefined
  const agent = agentsNow().agents.find((one) => one.id === named.agent)
  const model = agent?.models?.find((one) => one.id === named.model)
  // The tier a model runs on anyway (Cursor's Standard) is no mode.
  return model?.tiers?.find((tier) => !isFastTier(tier) && tier.id !== model.tier)
}

/** The mode's tier while its switch is on and the model declares it. */
export function modeFor(key: string): AgentTier | undefined {
  const tier = modeTierOf(key)
  return tier && modes.has(tier.id) ? tier : undefined
}

/** A mode beside the effort, as the effort control shows it. */
export type Mode = {
  name: string
  description?: string | undefined
  on: boolean
  set: (on: boolean) => void
  /** While on it runs in place of the level: the chip names it alone, the slider stands empty. */
  instead?: boolean
}

/** The mode the model in use (`key`) offers, whether it is on, and its switch; undefined when
    the model offers none. The effort control shows it at its slider's end
    (ModeButton) and names it on its chip while on (EffortPicker). */
export function useModeOf(key: string | undefined): Mode | undefined {
  const on = useModes()
  const tier = key ? modeTierOf(key) : undefined
  if (!tier) return undefined
  return {
    name: tier.name,
    description: tier.description,
    on: on.has(tier.id),
    set: (next: boolean) => setMode(tier.id, next),
  }
}

/** The mode of effort (Persistent) a model has as a switch: none where a tier of the model has
    the switch's place, and the mode is then the slider's last level. */
const effortModeOf = (model: Model) =>
  modeTierOf(model.id) ? undefined : model.efforts.find(isEffortMode)

/** The levels on the slider. */
export const effortLevels = (model: Model) =>
  effortModeOf(model) ? levelsOf(model.efforts) : model.efforts

/** The model's effort as the control shows it: its levels, the one the slider stands at, and its
    mode as the switch beside them. It is one or the other: the level before it is kept while the
    mode is on, to come back when it is turned off, and picking a level turns it off too. `pick`
    takes the effort to run at; the level is kept for `chat`, where there is one. */
export function useEffortScale(
  model: Model,
  effort: string,
  pick: (effort: string) => void,
  chat?: string,
) {
  const under = useSyncExternalStore(onLevelUnder, () => levelUnder(chat))
  const id = effortModeOf(model)
  const levels = effortLevels(model)
  const on = id !== undefined && effort === id
  const level = on ? carryEffort(under, undefined, model) : effort
  // A level can be picked and the mode flipped before the next render.
  const standing = useRef(level)
  useLayoutEffect(() => {
    standing.current = level
  })
  const mode: Mode | undefined =
    id === undefined
      ? undefined
      : {
          name: effortName(id),
          description: 'Keeps working on long-running tasks, in place of the level',
          on,
          set: (next) => {
            if (next) keepLevelUnder(standing.current, chat)
            pick(next ? id : standing.current)
          },
          instead: true,
        }
  return {
    levels,
    at: Math.max(0, levels.indexOf(level)),
    mode,
    choose: (at: number) => {
      standing.current = levels[at]!
      pick(standing.current)
    },
  }
}

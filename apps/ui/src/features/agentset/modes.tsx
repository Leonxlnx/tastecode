/**
 * A mode the model in use offers beside its effort, such as Claude Code's Ultracode: a tier the
 * agent declares on the model that is not its fast tier (fast.tsx keeps that one in the model
 * picker's tray). It is a switch of its own inside the effort control, never one more level: the level
 * stays as chosen and each message goes on the mode's tier while the switch is on and the model
 * declares it. One choice per mode for every model, kept on this computer, like Fast. Shared
 * code knows the mode only by what the agent declared: its id, its name and its description.
 */
import { useSyncExternalStore } from 'react'
import type { AgentTier } from '@yolren/contracts'
import { agentsNow } from '../../agents'
import { parseModelKey } from '../../models'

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
  const tiers = agent?.models?.find((model) => model.id === named.model)?.tiers ?? []
  return tiers.find((tier) => !isFastTier(tier))
}

/** The mode's tier while its switch is on and the model declares it. */
export function modeFor(key: string): AgentTier | undefined {
  const tier = modeTierOf(key)
  return tier && modes.has(tier.id) ? tier : undefined
}

/** The mode the model in use (`key`) offers, whether it is on, and its switch; undefined when
    the model offers none. The effort control shows it as a switch row under its slider and
    names it on its chip while on (EffortPicker). */
export function useModeOf(key: string | undefined) {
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

/**
 * A mode the model in use offers beside its effort, such as Claude Code's Ultracode: a tier the
 * agent declares on the model that is not its fast tier (fast.tsx keeps that one in the model
 * picker's tray). It is a switch of its own next to the effort, never one more level: the level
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

/** Its switch beside the effort, for the model in use (`value`, its key): the mode's own name,
    pressed while on, its description as the tip. Nothing when the model offers no mode. */
export function ModeSwitch({ value }: { value: string }) {
  const on = useModes()
  const tier = modeTierOf(value)
  if (!tier) return null
  const pressed = on.has(tier.id)
  return (
    <button
      type="button"
      className="yl-chat__part yl-chat__part--mode"
      aria-pressed={pressed}
      title={tier.description ? `${tier.name}: ${tier.description}` : tier.name}
      onClick={() => setMode(tier.id, !pressed)}
    >
      {tier.name}
    </button>
  )
}

/**
 * The fast tier, as the classic client's model picker has it (ModelSelectorPanel.tsx,
 * model-selector-utils.ts `getFastServiceTier`): where the model in use declares a faster tier
 * (one the model names `priority` or `fast`), the picker's tray has a switch for it. It's one
 * choice for every model, kept on this computer; each message goes on the fast tier while it's
 * on and its model has one, and on the model's own tier otherwise.
 */
import { useSyncExternalStore } from 'react'
import type { AgentTier } from '@yolren/contracts'
import { agentsNow } from '../../agents'
import { parseModelKey } from '../../models'
import { isFastTier, modeFor } from './modes'

const KEY = 'yolren.models.fast'
const listeners = new Set<() => void>()

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    return false
  }
}

let fast = read()

// Flipped in another window (a side chat of its own): it's the same choice here.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY && event.key !== null) return
    fast = read()
    for (const listener of listeners) listener()
  })

export function setFast(on: boolean) {
  fast = on
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {
    // Not kept: it lasts until the window closes.
  }
  for (const listener of listeners) listener()
}

/** Flips it: the picker's tray row, by pointer or keys. */
export const toggleFast = () => setFast(!fast)

export const isFast = () => fast

/** Told when it's flipped, here or in another window. */
export function onFast(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useFast = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => fast,
  )

/** A model's fast tier, by the picker's key for it, if it declares one. */
export function fastTierOf(key: string): AgentTier | undefined {
  const named = parseModelKey(key)
  if (!named) return undefined
  const agent = agentsNow().agents.find((one) => one.id === named.agent)
  const tiers = agent?.models?.find((model) => model.id === named.model)?.tiers ?? []
  return tiers.find(isFastTier)
}

/** The tier a message on this model goes on: the fast one while it's on, else the mode beside
    the effort while its switch is on (modes.tsx). */
export function tierFor(key: string): { tier?: string } {
  const tier = (fast ? fastTierOf(key) : undefined) ?? modeFor(key)
  return tier ? { tier: tier.id } : {}
}

/** Fast: a solid lightning bolt. */
function FastIcon() {
  return (
    <svg className="nd-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <path d="M9.35 1.3a.6.6 0 0 1 1.05.5L9.3 6.6h3.35a.6.6 0 0 1 .47.97l-6.47 8.07a.6.6 0 0 1-1.05-.5L6.7 10.4H3.35a.6.6 0 0 1-.47-.97Z" />
    </svg>
  )
}

/** The switch in the model picker's tray, for the model in use (`value`, its key). The picker
    keeps it among its rows (`fast`), so the arrow keys reach it and Enter flips it. */
export function FastRow({ value, onEnter }: { value: string; onEnter: () => void }) {
  const on = useFast()
  const tier = fastTierOf(value)
  if (!tier) return null
  return (
    <div
      data-row="fast"
      className="yl-dd__item"
      role="switch"
      aria-checked={on}
      onPointerEnter={onEnter}
      onClick={toggleFast}
    >
      <span className="yl-dd__icon">
        <FastIcon />
      </span>
      <span className="yl-dd__label">{tier.name}</span>
      <span className="yl-switch" data-on={on || undefined} aria-hidden />
    </div>
  )
}

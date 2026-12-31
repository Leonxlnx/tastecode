/**
 * The colour of the model picker and of what belongs to it: the effort slider and its mode, Send
 * and the model in use (the user: "add more colors like our main colors, to model picker, but add
 * in settings"). Chosen in Settings › Models and kept on this computer. `each` gives every family
 * of an agent's models its own, in the order the agent lists them; `ink` is the page's text colour,
 * as it was before. What the colours are is in styles/features/models.css.
 */
import { useSyncExternalStore } from 'react'
import { agentsNow } from '../../agents'
import { parseModelKey } from '../../models'

export const TINTS = [
  { id: 'violet', label: 'Violet' },
  { id: 'rose', label: 'Rose' },
  { id: 'blue', label: 'Blue' },
  { id: 'teal', label: 'Teal' },
  { id: 'green', label: 'Green' },
  { id: 'ink', label: 'Ink' },
  { id: 'each', label: 'One for each model' },
] as const
export type Tint = (typeof TINTS)[number]['id']
/** One a thing can wear; undefined is ink. */
export type Worn = Exclude<Tint, 'ink' | 'each'> | undefined

const EACH = ['rose', 'violet', 'blue', 'teal', 'green'] as const
const KEY = 'yolren.models.tint'

function read(): Tint {
  try {
    const kept = localStorage.getItem(KEY)
    return TINTS.find((one) => one.id === kept)?.id ?? 'violet'
  } catch {
    return 'violet'
  }
}

let tint = read()
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

// Chosen in another window: it's the same choice here.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY && event.key !== null) return
    tint = read()
    tell()
  })

export function setTint(next: Tint) {
  tint = next
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // Not kept: it lasts until the window closes.
  }
  tell()
}

export const tintNow = () => tint

export const useTint = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => tint,
  )

/** What a model wears, by the picker's key for it. */
export function wornBy(key: string | undefined, chosen: Tint): Worn {
  if (chosen === 'ink') return undefined
  if (chosen !== 'each') return chosen
  const named = key ? parseModelKey(key) : null
  const models = agentsNow().agents.find((one) => one.id === named?.agent)?.models ?? []
  const families = [...new Set(models.map((model) => model.family ?? model.id))]
  const own = models.find((model) => model.id === named?.model)
  const at = own ? families.indexOf(own.family ?? own.id) : 0
  return EACH[at % EACH.length]
}

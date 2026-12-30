/**
 * The keys a person chose for the app's own shortcuts (Settings › Keyboard shortcuts), kept on
 * this computer. Only what was changed is kept: every place goes on naming the key a shortcut
 * comes with, and asks here whether another one was chosen (`useKeys`). What the keys do stays
 * where it is; `appKeys.ts` turns a chosen press into the one the shortcut comes with.
 *
 * A chosen key is remembered by its place on the keyboard (`code`), so it also works while another
 * language's layout is on, with the sign it had when it was chosen as its name.
 */
import { useSyncExternalStore } from 'react'
import { typesCharacter } from '../../engine/lib/shortcut-keys'

const MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

/** The shortcuts a person can change: the window's own, and one for each tool of the right panel. */
export type KeyId =
  | 'search'
  | 'waiting'
  | 'settings'
  | 'shortcuts'
  | 'sidebar'
  | 'panel'
  | 'wide'
  | 'editor'
  | 'newTab'
  | 'closeTab'
  | 'reopenTab'
  | 'nextTab'
  | 'previousTab'
  | `tool:${string}`

/** `primary` is ⌘ on a Mac and Ctrl elsewhere; `control` is a Mac's own Ctrl. */
export type Chosen = {
  mod: 'primary' | 'control'
  code: string
  name: string
  shift: boolean
  alt: boolean
}

/** `null`: the person took the shortcut's key away. */
export type Choices = Readonly<Partial<Record<KeyId, Chosen | null>>>

export type Press = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>

const STORE = 'yolren.keys'

function readOne(value: unknown): Chosen | null | undefined {
  if (value === null) return null
  if (typeof value !== 'object' || value === undefined) return undefined
  const { mod, code, name, shift, alt } = value as Record<string, unknown>
  if (mod !== 'primary' && mod !== 'control') return undefined
  if (typeof code !== 'string' || !code || code.length > 32) return undefined
  if (typeof name !== 'string' || !name || name.length > 12) return undefined
  return { mod, code, name, shift: shift === true, alt: alt === true }
}

function read(): Choices {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE) ?? 'null')
    if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return {}
    const found: Partial<Record<KeyId, Chosen | null>> = {}
    for (const [id, value] of Object.entries(saved)) {
      const one = readOne(value)
      if (one !== undefined) found[id as KeyId] = one
    }
    return found
  } catch {
    return {}
  }
}

let choices = read()
const listeners = new Set<() => void>()

function tell(next: Choices) {
  choices = next
  shown = labels(next)
  for (const listener of listeners) listener()
}

/** Keeps these choices, in place of all there were; `undefined` is none. */
export function keepKeys(change: Choices) {
  const next = Object.fromEntries(
    Object.entries(change).filter(([, one]) => one !== undefined),
  ) as unknown as Choices
  try {
    if (Object.keys(next).length > 0) localStorage.setItem(STORE, JSON.stringify(next))
    else localStorage.removeItem(STORE)
  } catch {
    // Kept until the app closes.
  }
  tell(next)
}

// Changed in another window of the app.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === STORE || e.key === null) tell(read())
  })

export const chosenKeys = (): Choices => choices

/** Gives shortcuts other keys, or none (`null`), in one step. */
export function chooseKeys(change: Choices) {
  keepKeys({ ...choices, ...change })
}

/** Every shortcut has the key it comes with again. */
export const resetKeys = () => keepKeys({})

export function keyLabel(one: Chosen): string {
  if (MAC)
    return `${one.mod === 'control' ? '⌃' : ''}${one.alt ? '⌥' : ''}${one.shift ? '⇧' : ''}${one.mod === 'primary' ? '⌘' : ''}${one.name}`
  return `Ctrl ${one.alt ? 'Alt ' : ''}${one.shift ? 'Shift ' : ''}${one.name}`
}

type Labels = {
  /** The key to show for a shortcut that comes with `own`; nothing when it has none. */
  (id: KeyId, own: string): string | undefined
  /** The same for `aria-keyshortcuts`. */
  aria: (id: KeyId, own: string) => string | undefined
  /** What the person chose, as it is now. */
  choices: Choices
}

function labels(now: Choices): Labels {
  const show = (id: KeyId, own: string) => {
    const one = now[id]
    return one === undefined ? own : one === null ? undefined : keyLabel(one)
  }
  return Object.assign(show, {
    choices: now,
    aria: (id: KeyId, own: string) => {
      const one = now[id]
      if (one === undefined) return own
      if (one === null) return undefined
      const mod = MAC && one.mod === 'primary' ? 'Meta' : 'Control'
      const key = one.name.replace(' ', '')
      return `${mod}+${one.alt ? 'Alt+' : ''}${one.shift ? 'Shift+' : ''}${key}`
    },
  })
}

let shown = labels(choices)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** What to write beside a button or a menu row; a new function whenever a key was changed. */
export const useKeys = (): Labels => useSyncExternalStore(subscribe, () => shown)

/** Whether the press is this chosen key. */
export function pressedChosen(one: Chosen, e: Press): boolean {
  const held = one.mod === 'control' || !MAC ? e.ctrlKey && !e.metaKey : e.metaKey && !e.ctrlKey
  return (
    held &&
    e.code === one.code &&
    e.shiftKey === one.shift &&
    e.altKey === one.alt &&
    !typesCharacter(e, MAC)
  )
}

const NAMES: Record<string, string> = {
  Tab: 'Tab',
  Space: 'Space',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
}

const SIGN =
  /^(Key[A-Z]|Digit\d|Minus|Equal|Bracket(Left|Right)|Semicolon|Quote|Backquote|Backslash|Comma|Period|Slash|Intl\w+)$/

/**
 * What a press means as a shortcut: the key, or `undefined` for one that can't be a shortcut (no
 * Ctrl or ⌘, an editing key such as Enter or an arrow, or a press that types a character).
 */
export function chosenFrom(e: Press): Chosen | undefined {
  if (e.ctrlKey === e.metaKey || (!MAC && e.metaKey) || typesCharacter(e, MAC)) return undefined
  const fixed = NAMES[e.code]
  if (!fixed && !SIGN.test(e.code)) return undefined
  // ⌥ and Shift change what a key types (⌥B is ∫, Shift 1 is !); the key itself is named.
  const place = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1]
  const name =
    fixed ??
    (place && (e.altKey || (e.shiftKey && /\d/.test(place)) || !/^[\p{L}\p{N}]$/u.test(e.key))
      ? place
      : e.key.length === 1
        ? // ß has no capital of one letter.
          e.key.toUpperCase().length === 1
          ? e.key.toUpperCase()
          : e.key
        : place)
  if (!name) return undefined
  return {
    mod: MAC && e.ctrlKey ? 'control' : 'primary',
    code: e.code,
    name,
    shift: e.shiftKey,
    alt: e.altKey,
  }
}

/**
 * Whether a Terminal leaves this press to the app because the person chose it: they know what it
 * is for. A plain Ctrl and a letter still goes to the shell, which lives by those (Ctrl+C, Ctrl+R).
 */
export function chosenInTerminal(e: Press): boolean {
  return Object.values(choices).some((one) => one && !shellKey(one) && pressedChosen(one, e))
}

export const shellKey = (one: Chosen) =>
  (!MAC || one.mod === 'control') && !one.shift && !one.alt && /^Key[A-Z]$/.test(one.code)

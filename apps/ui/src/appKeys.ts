/**
 * The app's own window-wide keys: the rows Settings › Keyboard shortcuts shows under
 * "Everywhere", "Tabs" and "Right panel", each with the key presses that do it. The page shows
 * them from here, and the desktop shell takes the same presses out of a focused Browser page
 * (`windowChords`), so a key added here works from a Browser page without a second list.
 */
import { WAITING_KEYS } from './features/waiting/keys'
import { WAITING_WORDS } from './features/waiting/items'
import { panelTools } from './RightPanel'

const MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

/**
 * One key press. `primary` is ⌘ on a Mac and Ctrl elsewhere; `control` is Ctrl everywhere.
 * It matches when the key (lower case) or the physical key's code is the one named, and Shift
 * and Alt are exactly as given.
 */
export type Chord = {
  mod: 'primary' | 'control'
  key?: string
  code?: string
  shift?: boolean
  alt?: boolean
}

export type KeyRow = { label: string; keys: string; chords: Chord[] }

const mod = (key: string) => (MAC ? `⌘${key}` : `Ctrl ${key}`)
const alt = (key: string) => (MAC ? `⌥⌘${key}` : `Ctrl Alt ${key}`)
/** A Terminal sends these Ctrl keys to its shell, which has its own use for them (Terminal.tsx
    leftToApp); with ⌘ on a Mac the app keeps them. */
const notInTerminal = (label: string) => (MAC ? label : `${label} (not in a Terminal)`)

const primary = (key: string, more: Omit<Chord, 'mod' | 'key'> = {}): Chord => ({
  mod: 'primary',
  key,
  ...more,
})

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9]

/** Settings › Keyboard shortcuts, "Everywhere" and "Tabs". */
export function windowKeyGroups(): { name: string; rows: KeyRow[] }[] {
  return [
    {
      name: 'Everywhere',
      rows: [
        { label: notInTerminal('Search'), keys: mod('K'), chords: [primary('k')] },
        {
          label: WAITING_WORDS.title,
          keys: WAITING_KEYS,
          chords: [{ mod: 'primary', key: 'a', code: 'KeyA', shift: true }],
        },
        { label: 'Settings', keys: mod(','), chords: [primary(',')] },
        {
          label: 'Keyboard shortcuts',
          keys: mod('/'),
          chords: [primary('/'), primary('/', { shift: true })],
        },
        {
          label: notInTerminal('Open or close the sidebar'),
          keys: mod('B'),
          chords: [primary('b')],
        },
        // By the key, not its code: AltGr arrives as Ctrl+Alt on Windows, and AltGr+E types €.
        {
          label: notInTerminal('Open or close the right panel'),
          keys: alt('B'),
          chords: [primary('b', { alt: true })],
        },
        {
          label: notInTerminal('Hide the chat'),
          keys: alt('E'),
          chords: [primary('e', { alt: true })],
        },
        {
          label: 'Zoom in',
          keys: mod('+'),
          chords: [primary('='), primary('+'), primary('+', { shift: true })],
        },
        { label: 'Zoom out', keys: mod('-'), chords: [primary('-')] },
        { label: 'Actual size', keys: mod('0'), chords: [primary('0')] },
      ],
    },
    {
      name: 'Tabs',
      rows: [
        {
          label: notInTerminal('New tab'),
          keys: `${mod('T')}  or  ${mod('N')}`,
          chords: [primary('t'), primary('n')],
        },
        { label: notInTerminal('Close tab'), keys: mod('W'), chords: [primary('w')] },
        {
          label: 'Go to a tab',
          keys: MAC ? '⌘1 – ⌘9' : 'Ctrl 1 – 9',
          chords: DIGITS.map((n) => ({ mod: 'primary', code: `Digit${n}` }) as Chord),
        },
        {
          label: 'Next tab',
          keys: MAC ? '⌃Tab' : 'Ctrl Tab',
          chords: [{ mod: 'control', key: 'tab' }],
        },
        {
          label: 'Previous tab',
          keys: MAC ? '⌃⇧Tab' : 'Ctrl Shift Tab',
          chords: [{ mod: 'control', key: 'tab', shift: true }],
        },
      ],
    },
  ]
}

/** Settings › Keyboard shortcuts, "Right panel": each tool's key. */
export function panelKeyRows(): KeyRow[] {
  return panelTools().map((tool) => ({ label: tool.label, keys: tool.keys, chords: [tool.chord] }))
}

/** Every key press of the window-wide rows above. */
export function windowChords(): Chord[] {
  return [...windowKeyGroups().flatMap((group) => group.rows), ...panelKeyRows()].flatMap(
    (row) => row.chords,
  )
}

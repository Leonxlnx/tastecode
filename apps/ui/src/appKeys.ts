/**
 * The app's own window-wide keys: the rows Settings › Keyboard shortcuts shows under
 * "Everywhere", "Tabs" and "Right panel", each with the key presses that do it. The page shows
 * them from here. Each row also says whether a focused Browser page gives it up (`fromPages`):
 * only the keys a browser itself keeps from its pages (the tab keys and Settings) do, and the
 * desktop shell takes those presses out of the page (`windowChords`). Every other key, Ctrl+K,
 * Ctrl+B or Ctrl+J among them, stays with the page, which may use it itself (an editor's bold, a
 * site's command palette).
 */
import { WAITING_KEYS } from './features/waiting/keys'
import { WAITING_WORDS } from './features/waiting/items'
import { EDITOR_KEYS } from './features/editors/editors'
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

/** `fromPages`: the window takes these presses from a focused Browser page too. Required, so
    a new row has to choose. */
export type KeyRow = { label: string; keys: string; chords: Chord[]; fromPages: boolean }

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
        {
          label: notInTerminal('Search'),
          keys: mod('K'),
          chords: [primary('k')],
          fromPages: false,
        },
        {
          label: WAITING_WORDS.title,
          keys: WAITING_KEYS,
          chords: [{ mod: 'primary', key: 'a', code: 'KeyA', shift: true }],
          fromPages: false,
        },
        { label: 'Settings', keys: mod(','), chords: [primary(',')], fromPages: true },
        {
          label: 'Keyboard shortcuts',
          keys: mod('/'),
          chords: [primary('/'), primary('/', { shift: true })],
          fromPages: false,
        },
        {
          label: notInTerminal('Open or close the sidebar'),
          keys: mod('B'),
          chords: [primary('b')],
          fromPages: false,
        },
        // By the key, not its code: AltGr arrives as Ctrl+Alt on Windows, and AltGr+E types €.
        {
          label: notInTerminal('Open or close the right panel'),
          keys: alt('B'),
          chords: [primary('b', { alt: true })],
          fromPages: false,
        },
        {
          label: notInTerminal('Hide the chat'),
          keys: alt('E'),
          chords: [primary('e', { alt: true })],
          fromPages: false,
        },
        {
          label: notInTerminal('Open the folder in your code editor'),
          keys: EDITOR_KEYS,
          chords: [primary('o')],
          fromPages: false,
        },
        {
          label: 'Zoom in',
          keys: mod('+'),
          chords: [primary('='), primary('+'), primary('+', { shift: true })],
          // In a page they zoom the page (a Browser key, apps/desktop browser-shortcuts.ts).
          fromPages: false,
        },
        { label: 'Zoom out', keys: mod('-'), chords: [primary('-')], fromPages: false },
        { label: 'Actual size', keys: mod('0'), chords: [primary('0')], fromPages: false },
      ],
    },
    {
      name: 'Tabs',
      rows: [
        {
          label: notInTerminal('New tab'),
          keys: `${mod('T')}  or  ${mod('N')}`,
          chords: [primary('t'), primary('n')],
          fromPages: true,
        },
        {
          label: notInTerminal('Close tab'),
          keys: mod('W'),
          chords: [primary('w')],
          fromPages: true,
        },
        {
          label: 'Go to a tab',
          keys: MAC ? '⌘1 – ⌘9' : 'Ctrl 1 – 9',
          chords: DIGITS.map((n) => ({ mod: 'primary', code: `Digit${n}` }) as Chord),
          fromPages: true,
        },
        {
          label: 'Next tab',
          keys: MAC ? '⌃Tab' : 'Ctrl Tab',
          chords: [{ mod: 'control', key: 'tab' }],
          fromPages: true,
        },
        {
          label: 'Previous tab',
          keys: MAC ? '⌃⇧Tab' : 'Ctrl Shift Tab',
          chords: [{ mod: 'control', key: 'tab', shift: true }],
          fromPages: true,
        },
      ],
    },
  ]
}

/** Settings › Keyboard shortcuts, "Right panel": each tool's key. */
export function panelKeyRows(): KeyRow[] {
  // A page keeps them: Ctrl+I, Ctrl+J and the Ctrl+Shift letters are a page's keys too.
  return panelTools().map((tool) => ({
    label: tool.label,
    keys: tool.keys,
    chords: [tool.chord],
    fromPages: false,
  }))
}

/** The presses the window takes from a focused Browser page: those of the rows marked so. */
export function windowChords(): Chord[] {
  return [...windowKeyGroups().flatMap((group) => group.rows), ...panelKeyRows()]
    .filter((row) => row.fromPages)
    .flatMap((row) => row.chords)
}

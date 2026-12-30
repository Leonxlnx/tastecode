/**
 * The app's own window-wide keys: the rows Settings › Keyboard shortcuts shows under
 * "Everywhere", "Tabs" and "Right panel", each with the key presses that do it. The page shows
 * them from here. Each row also says whether a focused Browser page gives it up (`fromPages`):
 * only the keys a browser itself keeps from its pages (the tab keys and Settings) do, and the
 * desktop shell takes those presses out of the page (`windowChords`). Every other key, Ctrl+K,
 * Ctrl+B or Ctrl+J among them, stays with the page, which may use it itself (an editor's bold, a
 * site's command palette).
 *
 * A row with an `id` can have another key, the person's choice (features/shortcuts/keys.ts). The
 * rows are written with the key each comes with; `windowKeyGroups` and `panelKeyRows` give them
 * with the key each has now, and `ownPress` turns a press of a chosen key into the press the
 * window's handler knows.
 */
import {
  chosenKeys,
  keepKeys,
  keyLabel,
  pressedChosen,
  shellKey,
  type Choices,
  type Chosen,
  type KeyId,
  type Press,
} from './features/shortcuts/keys'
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
    a new row has to choose. `id`: a person can change its key. `shell`: a Terminal sends the
    key it has to its shell, which has its own use for it (Terminal.tsx leftToApp). With ⌘ on a
    Mac the app keeps it. */
export type KeyRow = {
  id?: KeyId
  label: string
  keys: string
  chords: Chord[]
  fromPages: boolean
  shell?: boolean
}

const mod = (key: string) => (MAC ? `⌘${key}` : `Ctrl ${key}`)
const alt = (key: string) => (MAC ? `⌥⌘${key}` : `Ctrl Alt ${key}`)

const primary = (key: string, more: Omit<Chord, 'mod' | 'key'> = {}): Chord => ({
  mod: 'primary',
  key,
  ...more,
})

export const REOPEN_TAB_KEYS = alt('T')

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9]

/** "Everywhere" and "Tabs", with the keys they come with. */
function ownGroups(): { name: string; rows: KeyRow[] }[] {
  return [
    {
      name: 'Everywhere',
      rows: [
        {
          id: 'search',
          label: 'Search',
          shell: !MAC,
          keys: mod('K'),
          chords: [primary('k')],
          fromPages: false,
        },
        {
          id: 'waiting',
          label: WAITING_WORDS.title,
          keys: WAITING_KEYS,
          chords: [{ mod: 'primary', key: 'a', code: 'KeyA', shift: true }],
          fromPages: false,
        },
        // While its notice is there, and not in a text field (ConnectionLine.tsx).
        {
          label: 'Undo Archive or Snooze',
          keys: mod('Z'),
          chords: [primary('z')],
          fromPages: false,
        },
        {
          id: 'settings',
          label: 'Settings',
          keys: mod(','),
          chords: [primary(',')],
          fromPages: true,
        },
        {
          id: 'shortcuts',
          label: 'Keyboard shortcuts',
          keys: mod('/'),
          chords: [primary('/'), primary('/', { shift: true })],
          fromPages: false,
        },
        {
          id: 'sidebar',
          label: 'Open or close the sidebar',
          shell: !MAC,
          keys: mod('B'),
          chords: [primary('b')],
          fromPages: false,
        },
        // By the key, not its code: AltGr arrives as Ctrl+Alt on Windows, and AltGr+E types €.
        {
          id: 'panel',
          label: 'Open or close the right panel',
          shell: !MAC,
          keys: alt('B'),
          chords: [primary('b', { alt: true })],
          fromPages: false,
        },
        {
          id: 'wide',
          label: 'Hide the chat',
          shell: !MAC,
          keys: alt('E'),
          chords: [primary('e', { alt: true })],
          fromPages: false,
        },
        {
          id: 'editor',
          label: 'Open the folder in your code editor',
          shell: !MAC,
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
          id: 'newTab',
          label: 'New chat in a new tab',
          shell: !MAC,
          keys: `${mod('T')}  or  ${mod('N')}`,
          chords: [primary('t'), primary('n')],
          fromPages: true,
        },
        {
          id: 'closeTab',
          label: 'Close tab',
          shell: !MAC,
          keys: mod('W'),
          chords: [primary('w')],
          fromPages: true,
        },
        // Not Ctrl+Shift+T, a browser's key for it: that one opens Tasks. AltGr+T types a letter
        // in some languages, so a page keeps it.
        {
          id: 'reopenTab',
          label: 'Reopen the closed tab',
          shell: !MAC,
          keys: REOPEN_TAB_KEYS,
          chords: [primary('t', { alt: true })],
          fromPages: false,
        },
        {
          label: 'Go to a tab',
          keys: MAC ? '⌘1 – ⌘9' : 'Ctrl 1 – 9',
          chords: DIGITS.map((n) => ({ mod: 'primary', code: `Digit${n}` }) as Chord),
          fromPages: true,
        },
        {
          id: 'nextTab',
          label: 'Next tab',
          keys: MAC ? '⌃Tab' : 'Ctrl Tab',
          chords: [{ mod: 'control', key: 'tab' }],
          fromPages: true,
        },
        {
          id: 'previousTab',
          label: 'Previous tab',
          keys: MAC ? '⌃⇧Tab' : 'Ctrl Shift Tab',
          chords: [{ mod: 'control', key: 'tab', shift: true }],
          fromPages: true,
        },
      ],
    },
  ]
}

/** "Right panel": each tool's key, as it comes. */
function ownPanelRows(): KeyRow[] {
  // A page keeps them: Ctrl+I, Ctrl+J and the Ctrl+Shift letters are a page's keys too.
  return panelTools().map((tool) => ({
    id: `tool:${tool.id}` as const,
    label: tool.label,
    keys: tool.keys,
    chords: [tool.chord],
    fromPages: false,
    shell: !MAC && !tool.chord.shift && !tool.chord.alt,
  }))
}

const chordOf = ({ mod, code, shift, alt }: Chosen): Chord => ({ mod, code, shift, alt })

/** A row with the key it has now. */
const withChosen =
  (chosen: Choices) =>
  (row: KeyRow): KeyRow => {
    const one = row.id && chosen[row.id]
    if (one === undefined) return row
    if (one === null) return { ...row, keys: '', chords: [], shell: false }
    return { ...row, keys: keyLabel(one), chords: [chordOf(one)], shell: shellKey(one) }
  }

/** Settings › Keyboard shortcuts, "Everywhere" and "Tabs". */
export const windowKeyGroups = (chosen = chosenKeys()): { name: string; rows: KeyRow[] }[] =>
  ownGroups().map((group) => ({ ...group, rows: group.rows.map(withChosen(chosen)) }))

/** Settings › Keyboard shortcuts, "Right panel". */
export const panelKeyRows = (chosen = chosenKeys()): KeyRow[] =>
  ownPanelRows().map(withChosen(chosen))

/** The presses the window takes from a focused Browser page: those of the rows marked so. */
export function windowChords(chosen = chosenKeys()): Chord[] {
  return [...windowKeyGroups(chosen).flatMap((group) => group.rows), ...panelKeyRows(chosen)]
    .filter((row) => row.fromPages)
    .flatMap((row) => row.chords)
}

/** `either`: Ctrl or ⌘, as the window's handler takes most of its keys. */
function pressed(chord: Chord, e: Press, either = false): boolean {
  const held = either
    ? e.ctrlKey || e.metaKey
    : chord.mod === 'control' || !MAC
      ? e.ctrlKey && !e.metaKey
      : e.metaKey && !e.ctrlKey
  return (
    held &&
    e.shiftKey === (chord.shift === true) &&
    e.altKey === (chord.alt === true) &&
    (chord.key === e.key.toLowerCase() || (chord.code !== undefined && chord.code === e.code))
  )
}

export type OwnPress = Press & Pick<KeyboardEvent, 'repeat' | 'detail' | 'preventDefault'>

/** The `detail` of a press that stands for an item of the desktop's menu (apps/desktop
    luneri-bridge.ts); a real one has 0. */
const FROM_MENU = 1

/** On a layout with other letters (Cyrillic, Greek) Ctrl and the K key give "л": such a press
    means the letter that stands on the key otherwise, as in every other app. */
function latinKey(e: Pick<Press, 'key' | 'code'>): string {
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1]
  return letter && /^\p{L}$/u.test(e.key) && !/^\p{Script=Latin}$/u.test(e.key)
    ? letter.toLowerCase()
    : e.key
}

/**
 * The press the window's handler should act on. A chosen key becomes the one its shortcut comes
 * with, so the handler knows only those; the key a shortcut came with means nothing any more once
 * the person gave it another (`null`). Without a choice, the press itself. An item of the
 * desktop's menu always does what it says.
 */
export function ownPress(e: OwnPress): OwnPress | null {
  const chosen = chosenKeys()
  const { code, ctrlKey, metaKey, altKey, shiftKey, repeat, detail } = e
  const key = latinKey(e)
  const press: OwnPress =
    key === e.key
      ? e
      : {
          key,
          code,
          ctrlKey,
          metaKey,
          altKey,
          shiftKey,
          repeat,
          detail,
          preventDefault: () => e.preventDefault(),
        }
  if (Object.keys(chosen).length === 0 || detail === FROM_MENU) return press
  const changed = [...ownGroups().flatMap((group) => group.rows), ...ownPanelRows()].filter(
    (row) => row.id && chosen[row.id] !== undefined,
  )
  const row = changed.find(({ id }) => {
    const one = chosen[id!]
    return one && pressedChosen(one, e)
  })
  if (row) {
    const own = row.chords[0]!
    const key = own.key ?? ''
    return {
      key: key === 'tab' ? 'Tab' : key,
      code: own.code ?? (/^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : ''),
      ctrlKey: own.mod === 'control' || !MAC,
      metaKey: own.mod === 'primary' && MAC,
      shiftKey: own.shift === true,
      altKey: own.alt === true,
      repeat,
      detail,
      preventDefault: () => e.preventDefault(),
    }
  }
  return changed.some((one) => one.chords.some((chord) => pressed(chord, press, true)))
    ? null
    : press
}

/** Gives a shortcut the key it comes with again. One that was given that key meanwhile goes back
    to its own too: two with the same key would leave one of them dead. */
export function resetKey(id: KeyId) {
  const rows = [...ownGroups().flatMap((group) => group.rows), ...ownPanelRows()]
  const without = (id: KeyId, choices: Choices): Choices => {
    let rest: Choices = { ...choices, [id]: undefined }
    const own = rows.find((row) => row.id === id)?.chords ?? []
    for (const other of Object.keys(choices) as KeyId[]) {
      const one = rest[other]
      if (one && own.some((chord) => pressed(chord, pressOf(one)))) rest = without(other, rest)
    }
    return rest
  }
  keepKeys(without(id, chosenKeys()))
}

/** The press that makes a chosen key. */
const pressOf = ({ mod, code, name, shift, alt }: Chosen): Press => ({
  key: latinKey({ key: name.toLowerCase(), code }),
  code,
  ctrlKey: mod === 'control' || !MAC,
  metaKey: mod === 'primary' && MAC,
  shiftKey: shift,
  altKey: alt,
})

/** Keys that mean something in a text, a file or the system, whatever the person chooses. */
const TAKEN: { label: string; chords: Chord[] }[] = [
  // With Shift: a Terminal's, where Ctrl+C stops what runs.
  { label: 'Copy', chords: [primary('c'), primary('c', { shift: true })] },
  { label: 'Paste', chords: [primary('v'), primary('v', { shift: true })] },
  { label: 'Cut', chords: [primary('x')] },
  { label: 'Select all', chords: [primary('a')] },
  { label: 'Undo', chords: [primary('z')] },
  { label: 'Redo', chords: [primary('y'), primary('z', { shift: true })] },
  { label: 'Find', chords: [primary('f')] },
  { label: 'Save', chords: [primary('s')] },
  { label: 'Go to file', chords: [primary('p')] },
  { label: 'Address field in the Browser', chords: [primary('l')] },
  { label: 'Go to a message', chords: [{ mod: 'control', key: 'g' }] },
  { label: 'Stop the agent', chords: [primary('.')] },
  {
    label: 'Move a tab',
    chords: [
      { mod: 'control', key: 'pageup', shift: true },
      { mod: 'control', key: 'pagedown', shift: true },
    ],
  },
  ...(MAC
    ? [
        { label: 'Quit', chords: [primary('q')] },
        { label: 'Hide the app', chords: [primary('h'), primary('h', { alt: true })] },
        { label: 'Minimise', chords: [primary('m')] },
        { label: 'Close the window', chords: [primary('w', { shift: true })] },
      ]
    : []),
]

/** What already has this key: another shortcut (with its `id` when it can give it up). */
export function whoHas(e: Press, except: KeyId): { id?: KeyId; label: string } | undefined {
  const rows = [...windowKeyGroups().flatMap((group) => group.rows), ...panelKeyRows()]
  const { code, ctrlKey, metaKey, altKey, shiftKey } = e
  const press = { key: latinKey(e), code, ctrlKey, metaKey, altKey, shiftKey }
  return [...rows.filter((row) => row.id !== except), ...TAKEN].find((row) =>
    row.chords.some((chord) => pressed(chord, press)),
  )
}

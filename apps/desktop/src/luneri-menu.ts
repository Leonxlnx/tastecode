import type { NativeMenuAction } from './menu-contract.js'

/**
 * The designer's interface has no menu listener: every command is a key its page listens
 * for (pages/NewDesign.tsx, RightPanel.tsx, ZoomPill.tsx). So a menu item reaches it as the
 * same key press, dispatched in the page by the luneri bridge. `primary` is ⌘ on macOS and
 * Ctrl elsewhere, as his page reads it.
 */
export type LuneriKeyChord = {
  key: string
  code: string
  primary: true
  shift?: true
  alt?: true
}

const MENU_KEYS = {
  // A new tab on New chat, ready to type in (his ⌘T).
  newChat: { key: 't', code: 'KeyT', primary: true },
  // Search over chats, projects and commands (his ⌘K).
  commandPalette: { key: 'k', code: 'KeyK', primary: true },
  searchSessions: { key: 'k', code: 'KeyK', primary: true },
  settings: { key: ',', code: 'Comma', primary: true },
  keybindings: { key: '/', code: 'Slash', primary: true },
  toggleSidebar: { key: 'b', code: 'KeyB', primary: true },
  toggleTerminal: { key: 'j', code: 'KeyJ', primary: true },
  // The right panel (his ⌘⌥B).
  toggleWorkspace: { key: 'b', code: 'KeyB', primary: true, alt: true },
  interrupt: { key: '.', code: 'Period', primary: true },
} satisfies Partial<Record<NativeMenuAction, LuneriKeyChord>>

/** The key press a menu action arrives as in the interface; undefined when it has none. */
export function luneriKeyFor(action: NativeMenuAction): LuneriKeyChord | undefined {
  return Object.hasOwn(MENU_KEYS, action) ? MENU_KEYS[action as keyof typeof MENU_KEYS] : undefined
}

export const LUNERI_ZOOM_KEYS = {
  in: { key: '=', code: 'Equal', primary: true },
  out: { key: '-', code: 'Minus', primary: true },
  reset: { key: '0', code: 'Digit0', primary: true },
} satisfies Record<'in' | 'out' | 'reset', LuneriKeyChord>

/** Menu actions the designer's interface has nothing for; their items do nothing there. */
export function unroutedLuneriActions(all: readonly NativeMenuAction[]): NativeMenuAction[] {
  return all.filter((action) => !luneriKeyFor(action))
}

export function isLuneriKeyChord(value: unknown): value is LuneriKeyChord {
  if (!value || typeof value !== 'object') return false
  const chord = value as Record<string, unknown>
  const flags = ['shift', 'alt'] as const
  return (
    typeof chord['key'] === 'string' &&
    chord['key'].length === 1 &&
    typeof chord['code'] === 'string' &&
    /^(?:Key[A-Z]|Digit[0-9]|Comma|Slash|Period|Equal|Minus)$/.test(chord['code']) &&
    chord['primary'] === true &&
    flags.every((flag) => chord[flag] === undefined || chord[flag] === true) &&
    Object.keys(chord).every((name) => ['key', 'code', 'primary', ...flags].includes(name))
  )
}

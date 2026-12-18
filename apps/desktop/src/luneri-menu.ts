import type { NativeMenuAction } from './menu-contract.js'

/**
 * The designer's interface has no menu listener of its own. A menu item whose command has a
 * key there reaches it as the same key press, dispatched in the page by the luneri bridge
 * (pages/NewDesign.tsx, RightPanel.tsx, ZoomPill.tsx listen). `primary` is ⌘ on macOS and
 * Ctrl elsewhere, as his page reads it. A command it has with no key (focusing the chat box,
 * opening Pull requests) arrives as a page command instead (apps/ui/src/desktopMenu.ts).
 * Items for commands it doesn't have at all are left out of the menu.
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

/**
 * Commands the interface has with no key: the page does them when the bridge passes them on.
 * focusComposer: the chat box of the tab that's up; previousChat / nextChat: the tab before or
 * after (as its Ctrl+Shift+Tab / Ctrl+Tab); toggleSessionPin: pins or unpins the chat that's
 * up; newProject: Open folder, its way of adding a folder; openPullRequests: Pull requests;
 * archiveSession: the chat row's Archive, for the chat that's up; toggleFastMode: the model
 * picker's Fast switch; toggleDesignMode: Creatify in the chat box that's up; switchProject:
 * the project picker of New chat's box, where the project of a chat is chosen (an open chat's
 * is fixed; Search, which the item used to open, lists chats first).
 * rollback and toggleIsolatedSession have no command there and stay out of the menu.
 */
export const LUNERI_PAGE_COMMANDS = [
  'focusComposer',
  'previousChat',
  'nextChat',
  'toggleSessionPin',
  'newProject',
  'openPullRequests',
  'archiveSession',
  'toggleFastMode',
  'toggleDesignMode',
  'switchProject',
] as const satisfies readonly NativeMenuAction[]

export type LuneriPageCommand = (typeof LUNERI_PAGE_COMMANDS)[number]

const pageCommands = new Set<unknown>(LUNERI_PAGE_COMMANDS)

export function isLuneriPageCommand(value: unknown): value is LuneriPageCommand {
  return pageCommands.has(value)
}

/** What a menu action becomes in the interface: a key press, a page command, or nothing. */
export type LuneriRoute =
  { key: LuneriKeyChord; command?: never } | { command: LuneriPageCommand; key?: never } | undefined

export function luneriRouteFor(action: NativeMenuAction): LuneriRoute {
  const key = luneriKeyFor(action)
  if (key) return { key }
  return isLuneriPageCommand(action) ? { command: action } : undefined
}

/** Menu actions the designer's interface has nothing for: their items are left out there. */
export function unroutedLuneriActions(all: readonly NativeMenuAction[]): NativeMenuAction[] {
  return all.filter((action) => !luneriRouteFor(action))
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

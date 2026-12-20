import type { MenuItemConstructorOptions } from 'electron'
import type {
  NativeMenuAction,
  NativeMenuActionSource,
  NativeMenuShortcut,
  NativeMenuShortcuts,
} from './menu-contract.js'

type AppMenuOptions = {
  appName: string
  isMacOS: boolean
  isDevelopment: boolean
  shortcuts: NativeMenuShortcuts
  onAction: (action: NativeMenuAction, source: NativeMenuActionSource) => void
  onZoom: (action: 'in' | 'out' | 'reset') => void
  onOpenDiagnostics: () => void
  /**
   * The page handles these keys itself (the luneri interface): on Windows and Linux the zoom
   * keys and Ctrl+W are shown but not taken by the menu, so they reach the page.
   */
  pageOwnsKeys?: boolean
  /**
   * Actions the page has no command for (the luneri interface): their items are left out,
   * with the separators and menus that leaves empty.
   */
  hiddenActions?: ReadonlySet<NativeMenuAction>
}

type MenuItem = MenuItemConstructorOptions

export function createApplicationMenuTemplate(options: AppMenuOptions): MenuItem[] {
  const action = (label: string, id: NativeMenuAction): MenuItem => {
    const accelerator = electronAccelerator(options.shortcuts[id])
    return {
      label,
      ...(accelerator ? { accelerator } : {}),
      ...(options.hiddenActions?.has(id) ? { visible: false } : {}),
      click: (_item, _window, event) =>
        options.onAction(id, event.triggeredByAccelerator ? 'accelerator' : 'menu'),
    }
  }
  const separator: MenuItem = { type: 'separator' }
  const pageKey: Partial<MenuItem> = options.pageOwnsKeys ? { registerAccelerator: false } : {}

  const template: MenuItem[] = [
    ...(options.isMacOS
      ? [
          {
            label: options.appName,
            submenu: [
              { role: 'about' },
              separator,
              action('Settings…', 'settings'),
              action('Keyboard Shortcuts…', 'keybindings'),
              separator,
              { role: 'services' },
              separator,
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              separator,
              { role: 'quit' },
            ],
          } satisfies MenuItem,
        ]
      : []),
    {
      label: 'File',
      submenu: [
        action('New Chat', 'newChat'),
        action('Add Project…', 'newProject'),
        action('Switch Project…', 'switchProject'),
        action('Open Pull Requests', 'openPullRequests'),
        separator,
        ...(options.isMacOS
          ? [{ role: 'close' } satisfies MenuItem]
          : [action('Settings…', 'settings'), separator, { role: 'quit' } satisfies MenuItem]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(options.isMacOS ? [{ role: 'pasteAndMatchStyle' } satisfies MenuItem] : []),
        { role: 'delete' },
        separator,
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        action('Command Palette…', 'commandPalette'),
        action('Search Chats…', 'searchSessions'),
        separator,
        action('Toggle Sidebar', 'toggleSidebar'),
        action('Toggle Terminal', 'toggleTerminal'),
        action('Toggle Workspace Tools', 'toggleWorkspace'),
        separator,
        {
          label: 'Actual Size',
          accelerator: 'CommandOrControl+0',
          click: () => options.onZoom('reset'),
          ...pageKey,
        },
        {
          label: 'Zoom In',
          accelerator: 'CommandOrControl+=',
          click: () => options.onZoom('in'),
          ...pageKey,
        },
        {
          label: 'Zoom Out',
          accelerator: 'CommandOrControl+-',
          click: () => options.onZoom('out'),
          ...pageKey,
        },
        separator,
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Chat',
      submenu: [
        action('Focus Composer', 'focusComposer'),
        action('Stop Response', 'interrupt'),
        separator,
        action('Previous Chat', 'previousChat'),
        action('Next Chat', 'nextChat'),
        separator,
        action('Pin or Unpin Chat', 'toggleSessionPin'),
        // The interface archives the chat that's up, as its chat row's Archive does.
        action('Archive Chat', 'archiveSession'),
        action('Open Restore Points…', 'rollback'),
      ],
    },
    {
      label: 'Workspace',
      submenu: [
        action('Toggle Fast Mode', 'toggleFastMode'),
        action('Toggle Creatify', 'toggleDesignMode'),
        action('Toggle Isolated Checkout', 'toggleIsolatedSession'),
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(options.isMacOS
          ? [separator, { role: 'front' } satisfies MenuItem]
          : [{ role: 'close', ...pageKey } satisfies MenuItem]),
      ],
    },
    {
      role: 'help',
      submenu: [
        ...(!options.isMacOS ? [action('Keyboard Shortcuts…', 'keybindings')] : []),
        {
          label: 'Open Diagnostics Folder',
          click: options.onOpenDiagnostics,
        },
        ...(options.isDevelopment
          ? [
              separator,
              { role: 'reload' } satisfies MenuItem,
              { role: 'toggleDevTools' } satisfies MenuItem,
            ]
          : []),
      ],
    },
  ]
  return options.hiddenActions?.size ? withoutHidden(template) : template
}

/** The template without its hidden items, the separators they leave doubled or at an end,
    and the menus they leave empty. */
function withoutHidden(items: MenuItem[]): MenuItem[] {
  const kept: MenuItem[] = []
  for (const item of items) {
    if (item.visible === false) continue
    if (Array.isArray(item.submenu)) {
      const submenu = withoutHidden(item.submenu)
      if (submenu.length > 0) kept.push({ ...item, submenu })
      continue
    }
    if (item.type === 'separator' && (kept.length === 0 || kept.at(-1)?.type === 'separator'))
      continue
    kept.push(item)
  }
  while (kept.at(-1)?.type === 'separator') kept.pop()
  return kept
}

export function electronAccelerator(
  shortcut: NativeMenuShortcut | null | undefined,
): string | undefined {
  if (!shortcut) return undefined
  const key = acceleratorKey(shortcut.key)
  if (!key) return undefined
  return [
    shortcut.primary ? 'CommandOrControl' : undefined,
    shortcut.alt ? 'Alt' : undefined,
    shortcut.shift ? 'Shift' : undefined,
    key,
  ]
    .filter(Boolean)
    .join('+')
}

function acceleratorKey(key: string): string | undefined {
  const normalized = key.trim().toLowerCase()
  if (normalized === 'arrowup') return 'Up'
  if (normalized === 'arrowdown') return 'Down'
  if (normalized === 'arrowleft') return 'Left'
  if (normalized === 'arrowright') return 'Right'
  if (normalized === 'space') return 'Space'
  if (normalized === 'escape') return 'Esc'
  if (normalized === 'delete') return 'Delete'
  if (normalized === 'backspace') return 'Backspace'
  if (normalized === 'enter') return 'Enter'
  if (normalized === 'tab') return 'Tab'
  if (/^f(?:[1-9]|1[0-9]|2[0-4])$/.test(normalized)) return normalized.toUpperCase()
  return normalized.length === 1 ? normalized.toUpperCase() : undefined
}

/**
 * The Mac's menu bar. The system's own items (Services, Hide, Undo, Copy, Minimise, …) are
 * written here; everything Syntax itself does comes from the page as rows (mac-menu-bar.ts), so
 * a menu never offers what can't be done and always names the key that works.
 *
 * The menus are the same from the first moment: until the page has said what is in them, those
 * that are all its own hold one grey row, and File already makes a new chat.
 */
import type { MenuItemConstructorOptions, NativeImage } from 'electron'
import type { BarMenu, BarRow, MenuBar } from './mac-menu-bar.js'

type Item = MenuItemConstructorOptions

/** The row that closes a tab: with another window in front, its key closes that window. */
export const CLOSE_TAB = 'close-tab'

export type MacMenuOptions = {
  appName: string
  isDevelopment: boolean
  bar: MenuBar
  /** Another window of the app is in front (a side chat of its own, a page's pop-up). */
  otherInFront: boolean
  /** One of Apple's symbols by its name; undefined where there is none. */
  symbol: (name: string) => NativeImage | undefined
  /** Whether this macOS draws section titles in menus. */
  titles: boolean
  onPick: (id: string, byKey: boolean) => void
  onOpenDiagnostics: () => void
  onOpenLicences: () => void
}

const LINE: Item = { type: 'separator' }

/**
 * macOS 26 gives the system's own item the key fn F and puts a second one with the known key
 * below it, and without that item it adds one itself. So the system's stays out of sight, and the
 * row that is seen is this one.
 */
const FULL_SCREEN: Item[] = [
  { role: 'togglefullscreen', visible: false },
  {
    label: 'Toggle Full Screen',
    accelerator: 'Control+Command+F',
    click: (_item, window) => {
      if (window?.fullScreenable) window.setFullScreen(!window.isFullScreen())
    },
  },
]

const FIRST: MenuBar = {
  file: [{ label: 'New Chat', id: 'new-chat', key: 'Command+N', icon: 'square.and.pencil' }],
}

/** An ampersand marks a key in Electron's labels; two of them draw one. */
const plain = (text: string) => text.replaceAll('&', '&&')

export function macMenuTemplate(options: MacMenuOptions): Item[] {
  const { appName, bar, otherInFront } = options
  const icon = (name: string | undefined): Pick<Item, 'icon'> => {
    const image = name ? options.symbol(name) : undefined
    return image ? { icon: image } : {}
  }
  const item = (row: BarRow): Item => {
    if ('line' in row) return LINE
    if ('title' in row)
      return options.titles
        ? { type: 'header', label: plain(row.title) }
        : { label: plain(row.title), enabled: false }
    const { label, id, key, on, off, anywhere, rows } = row
    return {
      label: plain(label),
      ...icon(row.icon),
      ...(off ? { enabled: false } : {}),
      ...(rows ? { submenu: tidy(rows.map(item)) } : {}),
      ...(on === undefined || rows ? {} : { type: 'checkbox' as const, checked: on }),
      // The keys are the main window's: with another one in front, only those that are not
      // about what it shows still work.
      ...(key && (!otherInFront || anywhere) ? { accelerator: key } : {}),
      ...(id === undefined
        ? {}
        : {
            click: (_item, _window, event) =>
              options.onPick(id, event.triggeredByAccelerator === true),
          }),
    }
  }
  const rows = (menu: BarMenu) => (bar[menu] ?? FIRST[menu] ?? []).map(item)
  /** A menu with nothing but the page's rows is there before the page is. */
  const own = (menu: BarMenu): Item[] => {
    const all = tidy(rows(menu))
    return all.length ? all : [{ label: 'Not ready yet', enabled: false }]
  }

  // With another window in front its key closes that window, as in every Mac app.
  const file = bar.file ?? FIRST.file ?? []
  const closesTabs = !otherInFront && file.some(isCloseTab)
  const closeWindow: Item = {
    role: 'close',
    label: 'Close Window',
    accelerator: closesTabs ? 'Shift+Command+W' : 'Command+W',
    ...icon('xmark.square'),
  }

  return [
    {
      label: appName,
      submenu: tidy([
        { role: 'about', label: `About ${appName}`, ...icon('info.circle') },
        ...rows('app'),
        LINE,
        { role: 'services' },
        LINE,
        { role: 'hide', label: `Hide ${appName}` },
        { role: 'hideOthers' },
        { role: 'unhide' },
        LINE,
        { role: 'quit', label: `Quit ${appName}` },
      ]),
    },
    {
      label: 'File',
      submenu: tidy([
        ...file.filter((row) => closesTabs || !isCloseTab(row)).map(item),
        closeWindow,
      ]),
    },
    {
      label: 'Edit',
      submenu: tidy([
        { role: 'undo' },
        { role: 'redo' },
        LINE,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
        LINE,
        ...rows('edit'),
        LINE,
        {
          label: 'Speech',
          ...icon('speaker.wave.2'),
          submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }],
        },
      ]),
    },
    { label: 'View', submenu: tidy([...rows('view'), LINE, ...FULL_SCREEN]) },
    { label: 'Go', submenu: own('go') },
    { label: 'Chat', submenu: own('chat') },
    { label: 'Agent', submenu: own('agent') },
    {
      // The role makes it the system's Window menu: macOS adds its own items to it.
      role: 'window',
      label: 'Window',
      submenu: tidy([
        { role: 'minimize' },
        { role: 'zoom' },
        LINE,
        ...rows('window'),
        LINE,
        { role: 'front' },
      ]),
    },
    {
      role: 'help',
      label: 'Help',
      submenu: tidy([
        ...rows('help'),
        LINE,
        {
          label: 'Open Diagnostics Folder',
          ...icon('folder.badge.gearshape'),
          click: options.onOpenDiagnostics,
        },
        {
          label: 'Open-Source Licenses',
          ...icon('doc.text'),
          click: options.onOpenLicences,
        },
        ...(options.isDevelopment
          ? [
              LINE,
              {
                label: 'Developer',
                ...icon('hammer'),
                submenu: [
                  { role: 'reload' },
                  { role: 'forceReload' },
                  { role: 'toggleDevTools' },
                ] satisfies Item[],
              },
            ]
          : []),
      ]),
    },
  ]
}

const isCloseTab = (row: BarRow) => 'id' in row && row.id === CLOSE_TAB

/** No line first, last or after another: a menu's groups come and go. */
function tidy(items: Item[]): Item[] {
  const kept: Item[] = []
  for (const item of items) {
    if (item.type === 'separator' && (!kept.length || kept.at(-1)?.type === 'separator')) continue
    kept.push(item)
  }
  while (kept.at(-1)?.type === 'separator') kept.pop()
  return kept
}

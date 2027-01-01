/** IPC channels between the luneri bridge (preload) and main. One list so both sides agree. */
export const LUNERI_CHANNELS = {
  hostConnect: 'luneri:hostConnect',
  hostPort: 'luneri:hostPort',
  openFolder: 'luneri:openFolder',
  openFolders: 'luneri:openFolders',
  /** What the things dropped on the page are: folders, or why not. */
  dropped: 'luneri:dropped',
  fullScreen: 'luneri:fullScreen',
  maximized: 'luneri:maximized',
  trash: 'luneri:trash',
  reveal: 'luneri:reveal',
  popOut: 'luneri:popOut',
  pin: 'luneri:pin',
  notify: 'luneri:notify',
  notificationClick: 'luneri:notificationClick',
  /** A notification came up where the system plays no sound with one: the page plays it. */
  notificationSound: 'luneri:notificationSound',
  /** Chats were seen: what the system still shows of them goes. */
  notificationsSeen: 'luneri:notificationsSeen',
  /** What the system does with the notifications now (notification-state.ts). */
  notificationState: 'luneri:notificationState',
  /** Shows one and answers what came of it. */
  notificationTest: 'luneri:notificationTest',
  /** Opens the system's page about them. */
  notificationSettings: 'luneri:notificationSettings',
  /** Whether the window is in front of the person (window-front.ts). */
  front: 'luneri:front',
  /** A right click in a terminal: main shows Copy and Paste. */
  terminalMenu: 'luneri:terminalMenu',
  minimize: 'luneri:minimize',
  toggleMaximize: 'luneri:toggleMaximize',
  close: 'luneri:close',
  /** The interface's light or dark choice; answers whether the window is dark. */
  theme: 'luneri:theme',
  /** The ground each look's theme gives the window, for before its page is there. */
  grounds: 'luneri:grounds',
  /** The window of glass (window-glass.ts): asks with nothing, sets with a boolean; answers how it is. */
  glass: 'luneri:glass',
  /** The system's own transparency was switched on or off. */
  glassChanged: 'luneri:glassChanged',
  /** A dropped or picked picture only the system can open; answers it as a data URL. */
  picture: 'luneri:picture',
  /** A menu item, as the key press the page listens for (luneri-menu.ts). */
  key: 'luneri:key',
  /** A menu item the page does as a command of its own, with no key (luneri-menu.ts). */
  command: 'luneri:command',
  /** A web address the page opens in a top tab of its own (a link's native menu). */
  openTab: 'luneri:openTab',
  /** The zoom the page just applied, so the macOS traffic lights follow the top row. */
  zoom: 'luneri:zoom',
} as const

/** The window message the page's host.ts waits for (apps/ui/src/host.ts). */
export const HOST_PORT_MESSAGE = 'yolren:host-port'

/** The window message a page command arrives as (apps/ui/src/desktopMenu.ts). */
export const MENU_COMMAND_MESSAGE = 'tastecode:menu'

/** The window message a web address to open in a top tab arrives as (apps/ui/src/tabAsk.ts). */
export const OPEN_TAB_MESSAGE = 'tastecode:open-tab'

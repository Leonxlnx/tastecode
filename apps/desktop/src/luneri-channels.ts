/** IPC channels between the luneri bridge (preload) and main. One list so both sides agree. */
export const LUNERI_CHANNELS = {
  hostConnect: 'luneri:hostConnect',
  hostPort: 'luneri:hostPort',
  openFolder: 'luneri:openFolder',
  fullScreen: 'luneri:fullScreen',
  maximized: 'luneri:maximized',
  trash: 'luneri:trash',
  reveal: 'luneri:reveal',
  popOut: 'luneri:popOut',
  pin: 'luneri:pin',
  notify: 'luneri:notify',
  notificationClick: 'luneri:notificationClick',
  minimize: 'luneri:minimize',
  toggleMaximize: 'luneri:toggleMaximize',
  close: 'luneri:close',
  /** A menu item, as the key press the page listens for (luneri-menu.ts). */
  key: 'luneri:key',
  /** A menu item the page does as a command of its own, with no key (luneri-menu.ts). */
  command: 'luneri:command',
} as const

/** The window message the page's host.ts waits for (apps/ui/src/host.ts). */
export const HOST_PORT_MESSAGE = 'yolren:host-port'

/** The window message a page command arrives as (apps/ui/src/desktopMenu.ts). */
export const MENU_COMMAND_MESSAGE = 'tastecode:menu'

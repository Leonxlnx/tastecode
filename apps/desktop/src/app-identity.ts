import path from 'node:path'
import type { Shell } from 'electron'

/** What installed copies are known by on Windows. It never changes with the product's name. */
const INSTALLED_ID = 'dev.tastecode.desktop'
const DEV_ID = `${INSTALLED_ID}.dev`

/**
 * Windows gives a taskbar button the icon of the Start menu shortcut that carries the app's id,
 * whatever icon the window has. Run from the repository under the installed app's id, this app
 * wore the icon of the release installed next to it, so it has an id of its own there.
 */
export function appUserModelId(packaged: boolean): string {
  return packaged ? INSTALLED_ID : DEV_ID
}

/**
 * What Windows starts when a notification is pressed that no running copy of the app has shown: a
 * COM class, written into the Start menu shortcut and the registry by Electron. Left to itself
 * Electron takes a new random one whenever it finds no shortcut with one (every update writes the
 * shortcut anew), and a notification from before then leads nowhere.
 */
export function toastActivatorId(packaged: boolean): string {
  return packaged
    ? '{6F0E7C52-41B8-4C0C-9E33-8D0B6B7A51F4}'
    : '{B2A9D3E7-5C16-4F0E-8A47-1D94C3E60B28}'
}

/**
 * Whether the Start menu's shortcut starts this copy of the app. Electron points it at whatever
 * copy says it is there for notifications, so a copy beside the installed one (a build being
 * tried) must not say so as it starts: the installed app's own shortcut would open that copy.
 */
export function ownsShortcut(
  appData: string,
  name: string,
  program: string,
  shell: Pick<Shell, 'readShortcutLink'>,
): boolean {
  const link = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${name}.lnk`)
  try {
    return shell.readShortcutLink(link).target.toLowerCase() === program.toLowerCase()
  } catch {
    // There is no such shortcut.
    return false
  }
}

/**
 * With its first notification Electron makes a shortcut for an id that has none, `Electron.lnk`
 * with Electron's own icon, and the taskbar takes that one. It gets this app's icon instead. Another
 * app run from its repository uses the same file: with an id that is not ours it is left alone.
 */
export function keepDevIcon(
  appData: string,
  icon: string,
  shell: Pick<Shell, 'readShortcutLink' | 'writeShortcutLink'>,
): void {
  const link = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk')
  try {
    const now = shell.readShortcutLink(link)
    if (now.appUserModelId !== DEV_ID || now.icon === icon) return
    shell.writeShortcutLink(link, 'update', { ...now, icon, iconIndex: 0 })
  } catch {
    // There is no such shortcut yet.
  }
}

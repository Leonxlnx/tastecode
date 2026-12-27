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

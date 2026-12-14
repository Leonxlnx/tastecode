/**
 * The open-source licences that ship with the app: electron-builder copies the notices into
 * the app's resources (package.json `extraResources`: LICENSE, NOTICE, THIRD_PARTY_NOTICES.md,
 * THIRD_PARTY_LICENSES.txt and the `licenses` folder). Settings > About opens that folder in
 * the system's file manager with the notices file picked out; there is no viewer of its own.
 */
import { access } from 'node:fs/promises'
import path from 'node:path'

export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.md'

/**
 * Where the notices file is: in the resources of a packaged app, at the checkout's root for
 * one run from source (the app's path is apps/desktop there).
 */
export function noticesFile(packaged: boolean, resources: string, appPath: string): string {
  return packaged
    ? path.join(resources, NOTICES_FILE)
    : path.join(appPath, '..', '..', NOTICES_FILE)
}

/** Shows the notices file in its folder; false when it is not there. */
export async function openNotices(file: string, show: (file: string) => void): Promise<boolean> {
  try {
    await access(file)
  } catch {
    return false
  }
  show(file)
  return true
}

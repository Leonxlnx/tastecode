import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Whether `url` is the renderer file the app itself loaded. Chromium reports
 * file URLs with an upper-case drive letter, while the loaded path keeps the
 * case the executable was started with (`c:\…` from a terminal), so Windows
 * compares the way its file system does: case-insensitively.
 */
export function isRendererFileUrl(
  url: string,
  indexPath: string,
  windows = process.platform === 'win32',
): boolean {
  const parsed = new URL(url)
  if (parsed.protocol !== 'file:') return false
  parsed.hash = ''
  parsed.search = ''
  const file = fileURLToPath(parsed, { windows })
  return windows ? path.win32.relative(file, indexPath) === '' : file === indexPath
}

/**
 * The URL the renderer file is loaded from. Electron's `loadFile` leaves a `%`
 * in the install path unescaped, so the reported URL no longer decodes to it.
 */
export function rendererFileUrl(indexPath: string, windows = process.platform === 'win32'): string {
  return pathToFileURL(indexPath, { windows }).href
}

/**
 * The development renderer server named by HARNESS_DEV_SERVER (set by `pnpm dev`), or
 * undefined. A packaged app never honours it: its page is trusted as the app's own renderer
 * and gets the bridge and the host port, so an environment variable (a poisoned shortcut, a
 * launcher script, a user-level variable) must not be able to choose it.
 */
export function devServerUrl(env: NodeJS.ProcessEnv, packaged: boolean): string | undefined {
  return packaged ? undefined : env['HARNESS_DEV_SERVER']
}

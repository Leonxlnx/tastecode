import os from 'node:os'
import path from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
import { projectFilePath } from './project-file-path.js'

/**
 * "Open with the default app" for a file a chat names (features/links/open.ts in the window).
 *
 * The decision is made here, never in the window: a file opens with its default app only when
 * it is a plain file of a kind people open to look at (`opensForLooking`), inside the chat's
 * folder. Everything else (a folder, which on macOS can be an app bundle; a program, a script,
 * a shortcut; any type not on the list, a file without an extension) is shown selected in its
 * folder instead, so a file an agent wrote never runs from a click that meant to look at it.
 */

/** What people open to look at: pictures, PDF, pages, audio and video. */
const FOR_LOOKING = new Set([
  // pictures
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.bmp',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
  '.ico',
  '.svg',
  // documents
  '.pdf',
  '.html',
  '.htm',
  // Office documents stay off for now: files an agent writes carry no mark of the web, so they
  // would open without Protected View (an external template or link reaches the network).
  // audio
  '.mp3',
  '.wav',
  '.m4a',
  '.aac',
  '.flac',
  '.ogg',
  '.opus',
  // video
  '.mp4',
  '.m4v',
  '.mov',
  '.webm',
  '.mkv',
  '.avi',
])

/** The list above, for the security review and the report. */
export const OPENS_FOR_LOOKING: readonly string[] = [...FOR_LOOKING]

/** Whether a file's name says it is a kind people open to look at (its last extension). */
export function opensForLooking(file: string): boolean {
  const name = path.basename(file.replace(/[\\/]+$/, ''))
  const dot = name.lastIndexOf('.')
  return dot > 0 && FOR_LOOKING.has(name.slice(dot).toLowerCase())
}

export type OpenedWithApp = '' | 'shown' | 'failed'

export type OpenFileDeps = {
  openPath(file: string): Promise<string>
  showItemInFolder(file: string): void
  homedir?: () => string
}

/**
 * A chat folder that holds a whole home folder (the home folder itself, or a folder above it such
 * as C:\Users, /Users or /home) or is a drive's root: nothing opens from it.
 */
export function tooWide(root: string, home: string): boolean {
  const resolved = path.resolve(root.startsWith('~') ? path.join(home, root.slice(1)) : root)
  if (resolved === path.parse(resolved).root) return true
  const fold = (value: string) => {
    const plain = path.resolve(value).replace(/[\\/]+$/, '')
    return process.platform === 'win32' || process.platform === 'darwin'
      ? plain.toLowerCase()
      : plain
  }
  const top = fold(resolved)
  const mine = fold(home)
  return mine === top || mine.startsWith(`${top}${path.sep}`)
}

export async function openProjectFile(
  value: unknown,
  projectRootValue: unknown,
  deps: OpenFileDeps,
): Promise<OpenedWithApp> {
  // Inside the chat's folder, symlinks followed and confined (throws otherwise).
  const file = await projectFilePath(value, projectRootValue)
  const show = (): OpenedWithApp => {
    deps.showItemInFolder(file)
    return 'shown'
  }
  const home = (deps.homedir ?? os.homedir)()
  if (typeof projectRootValue !== 'string' || tooWide(projectRootValue, home)) return show()
  const first = await lstat(file)
  if (!first.isFile() || !opensForLooking(file)) return show()
  // Checked again right at the open, on the real path: the agent works while the person clicks,
  // and a swap to a link or a folder between the first look and here must not open it.
  const real = await realpath(file)
  await projectFilePath(real, projectRootValue)
  const now = await lstat(real)
  if (!now.isFile() || !opensForLooking(real)) return show()
  return (await deps.openPath(real)) === '' ? '' : 'failed'
}

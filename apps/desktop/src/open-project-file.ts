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

/** What people open to look at: pictures, PDF, pages, office documents without macros, media. */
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
  '.docx',
  '.xlsx',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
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

/** A chat folder that is the home folder or a drive's root holds everything: nothing opens. */
function tooWide(root: string, home: string): boolean {
  const resolved = path.resolve(root.startsWith('~') ? path.join(home, root.slice(1)) : root)
  if (resolved === path.parse(resolved).root) return true
  const same = (a: string, b: string) =>
    process.platform === 'win32' || process.platform === 'darwin'
      ? a.toLowerCase() === b.toLowerCase()
      : a === b
  return same(resolved.replace(/[\\/]+$/, ''), path.resolve(home).replace(/[\\/]+$/, ''))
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

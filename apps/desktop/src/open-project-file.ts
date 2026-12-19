import os from 'node:os'
import path from 'node:path'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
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
  // Office documents are not on this list: see OFFICE_MARKED below.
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

/**
 * Word, Excel and PowerPoint documents (and their OpenDocument kin): opened only on Windows, and
 * only once the file carries the mark of a download (`markFromInternet`). A file an agent wrote
 * has no such mark, and Office would open it outside Protected View, where an external template
 * or link reaches the network (and leaks the Windows login hash). With the mark, Office opens it
 * in Protected View. Legacy and macro types (.doc .xls .ppt .docm .xlsm .pptm .rtf ...) stay off.
 * macOS and Linux: shown in their folder, as nobody here has checked Protected View there.
 */
const OFFICE_MARKED = new Set(['.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp'])

/** The list above, for the security review and the report. */
export const OPENS_WHEN_MARKED: readonly string[] = [...OFFICE_MARKED]

const lastExtension = (file: string) => {
  const name = path.basename(file.replace(/[\\/]+$/, ''))
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/** Whether a file's name says it is an Office document that opens here once it is marked. */
export function opensWhenMarked(file: string, platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' && OFFICE_MARKED.has(lastExtension(file))
}

/** The zone of a Zone.Identifier stream's text, or null when it names none. */
export function zoneOf(text: string): number | null {
  const found = /^\s*ZoneId\s*=\s*(\d+)\s*$/im.exec(text)
  return found ? Number(found[1]) : null
}

const INTERNET = 3
const MARK = '[ZoneTransfer]\r\nZoneId=3\r\n'

/**
 * Marks a file as downloaded from the internet, the way a browser does: the NTFS stream
 * `<file>:Zone.Identifier` with ZoneId=3. A mark that is already as strict (3, internet) or
 * stricter (4, restricted) is left as it is. True only when the mark was read back afterwards;
 * false on any failure (a volume without named streams, a read-only file, anything else), and
 * then the file must not be opened.
 */
export async function markFromInternet(file: string): Promise<boolean> {
  const stream = `${file}:Zone.Identifier`
  const zone = async () => {
    try {
      return zoneOf(await readFile(stream, 'utf8'))
    } catch {
      return null
    }
  }
  try {
    // Writing a stream of a missing file would create the file: only an existing plain file.
    if (!(await lstat(file)).isFile()) return false
    const before = await zone()
    if (before === null || before < INTERNET) await writeFile(stream, MARK)
    const after = await zone()
    return after !== null && after >= INTERNET
  } catch {
    return false
  }
}

export type OpenedWithApp = '' | 'shown' | 'failed'

export type OpenFileDeps = {
  openPath(file: string): Promise<string>
  showItemInFolder(file: string): void
  homedir?: () => string
  platform?: NodeJS.Platform
  /** `markFromInternet` unless a test replaces it. */
  markFromInternet?: (file: string) => Promise<boolean>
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
  const platform = deps.platform ?? process.platform
  const opens = (name: string) => opensForLooking(name) || opensWhenMarked(name, platform)
  const first = await lstat(file)
  if (!first.isFile() || !opens(file)) return show()
  // Checked again right at the open, on the real path: the agent works while the person clicks,
  // and a swap to a link or a folder between the first look and here must not open it.
  const real = await realpath(file)
  await projectFilePath(real, projectRootValue)
  const now = await lstat(real, { bigint: true })
  if (!now.isFile() || !opens(real)) return show()
  if (!opensForLooking(real)) {
    // An Office document: marked as downloaded on its real path first, so Office opens it in
    // Protected View. No mark, no open. And the file marked must still be the file opened.
    if (!(await (deps.markFromInternet ?? markFromInternet)(real))) return show()
    const marked = await lstat(real, { bigint: true })
    if (!marked.isFile() || marked.ino !== now.ino || marked.dev !== now.dev) return show()
  }
  return (await deps.openPath(real)) === '' ? '' : 'failed'
}

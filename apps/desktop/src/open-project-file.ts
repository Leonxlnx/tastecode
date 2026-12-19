import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { projectFilePath } from './project-file-path.js'

// reg.exe is a native program started by its full path, with its arguments as a list: no shell.
const run = promisify(execFile)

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
 * Word, Excel and PowerPoint documents: opened only on Windows, only when Microsoft Office is the
 * program registered for the type (`officeOpens`), and only once the file carries the mark of a
 * download (`markFromInternet`). A file an agent wrote has no such mark, and Office would open it
 * outside Protected View, where an external template or link reaches the network (and leaks the
 * Windows login hash). With the mark, Office opens it in Protected View (unless the person or a
 * policy switched that off). Another program (LibreOffice has no Protected View), the
 * OpenDocument types, legacy and macro types (.doc .xls .ppt .docm .xlsm .pptm .rtf ...) and
 * macOS and Linux, where nobody here has checked Protected View: shown in their folder.
 */
const OFFICE_MARKED = new Set(['.docx', '.xlsx', '.pptx'])

/** The list above, for the security review and the report. */
export const OPENS_WHEN_MARKED: readonly string[] = [...OFFICE_MARKED]

/** Microsoft Office's own class names for each type (Word.Document.12 and so on). */
const OFFICE_PROGID = {
  '.docx': /^Word\.Document\.\d+$/i,
  '.xlsx': /^Excel\.Sheet\.\d+$/i,
  '.pptx': /^PowerPoint\.Show\.\d+$/i,
} satisfies Record<string, RegExp>

const lastExtension = (file: string) => {
  const name = path.basename(file.replace(/[\\/]+$/, ''))
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/** Whether a file's name says it is an Office document that opens here once it is marked. */
export function opensWhenMarked(file: string, platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' && OFFICE_MARKED.has(lastExtension(file))
}

/** Whether every class name registered for the type is Microsoft Office's own (none: false). */
export function isOfficeHandler(extension: string, progIds: readonly string[]): boolean {
  const key = extension.toLowerCase()
  const office = key in OFFICE_PROGID ? OFFICE_PROGID[key as keyof typeof OFFICE_PROGID] : null
  return !!office && progIds.length > 0 && progIds.every((id) => office.test(id.trim()))
}

/** The string value reg.exe prints for one key and value, or null (missing, unset, an error). */
async function registryString(key: string, value: string | null): Promise<string | null> {
  const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
  const args = ['query', key, ...(value === null ? ['/ve'] : ['/v', value])]
  try {
    const { stdout } = await run(reg, args, { windowsHide: true, timeout: 5000 })
    const found = /\sREG_SZ\s+(.+?)\s*$/m.exec(stdout)
    return found?.[1] ?? null
  } catch {
    return null
  }
}

/**
 * Whether Windows opens this type with Microsoft Office: the person's own choice (UserChoiceLatest
 * and UserChoice, every one present must be Office's), else the type's class under HKCR. Anything
 * else, an unset value or a registry that cannot be read: false.
 */
export async function officeOpens(extension: string): Promise<boolean> {
  const exts = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${extension}`
  const chosen = (
    await Promise.all(
      ['UserChoiceLatest', 'UserChoice'].map((key) => registryString(`${exts}\\${key}`, 'ProgId')),
    )
  ).filter((id): id is string => id !== null)
  if (chosen.length > 0) return isOfficeHandler(extension, chosen)
  const fallback = await registryString(`HKCR\\${extension}`, null)
  return fallback !== null && isOfficeHandler(extension, [fallback])
}

/**
 * The zone a Zone.Identifier stream's text gives, read the way Windows reads it and stricter: the
 * first line must be `[ZoneTransfer]`, and that section must hold exactly one ZoneId. Anything
 * else (another section first, two ZoneIds, no ZoneId) is null and is not trusted.
 */
export function zoneOf(text: string): number | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines[0]?.toLowerCase() !== '[zonetransfer]') return null
  const section = lines.slice(1)
  const end = section.findIndex((line) => line.startsWith('['))
  const ids = (end < 0 ? section : section.slice(0, end))
    .map((line) => /^ZoneId\s*=\s*(\d+)$/i.exec(line))
    .filter((found) => found !== null)
  return ids.length === 1 && ids[0] ? Number(ids[0][1]) : null
}

const MARK = '[ZoneTransfer]\r\nZoneId=3\r\n'

/**
 * Marks a file as downloaded from the internet, the way a browser does: the NTFS stream
 * `<file>:Zone.Identifier`, written whole as `[ZoneTransfer]` and `ZoneId=3`. Only a mark that
 * reads strictly as 4 (restricted, stricter still) is kept; whatever else is there is replaced.
 * True only when the stream reads back strictly as zone 3 or 4; false on any failure (a volume
 * without named streams, a read-only file, anything else), and then the file must not be opened.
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
    if ((await zone()) !== 4) await writeFile(stream, MARK)
    const after = await zone()
    return after === 3 || after === 4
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
  /** `officeOpens` unless a test replaces it. */
  officeOpens?: (extension: string) => Promise<boolean>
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
    // An Office document: only for Microsoft Office, and marked as downloaded on its real path
    // first, so Office opens it in Protected View. No mark, no open. A file with a second name (a
    // hard link) may be one outside the chat's folder: never marked. And the file marked must
    // still be the file opened.
    if (now.nlink !== 1n) return show()
    if (!(await (deps.officeOpens ?? officeOpens)(lastExtension(real)))) return show()
    if (!(await (deps.markFromInternet ?? markFromInternet)(real))) return show()
    const marked = await lstat(real, { bigint: true })
    if (!marked.isFile() || marked.ino !== now.ino || marked.dev !== now.dev) return show()
  }
  return (await deps.openPath(real)) === '' ? '' : 'failed'
}

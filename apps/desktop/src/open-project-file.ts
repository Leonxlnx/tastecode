import { execFile, spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import {
  type Ancestry,
  descendsFrom,
  descendsFromImage,
  HOLD_CEILING_MS,
  holdEndText,
  holdForOffice,
  type OfficeHold,
} from './office-hold.js'
import {
  commandParts,
  isLaunchedOffice,
  officeNames,
  starterNames,
  isOfficeHolder,
  isOfficeLauncher,
  readSigner,
  starterCommand,
  type Signer,
} from './office-launcher.js'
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

/** The program each type's Office class must start. */
const OFFICE_PROGRAM = {
  '.docx': 'winword.exe',
  '.xlsx': 'excel.exe',
  '.pptx': 'powerpnt.exe',
} satisfies Record<keyof typeof OFFICE_PROGID, string>

/** Whether a class's open command starts Office's own program for the type (by its file name). */
export function isOfficeCommand(extension: string, command: string | null): boolean {
  const key = extension.toLowerCase()
  if (command === null || !(key in OFFICE_PROGRAM)) return false
  const found = /^\s*"([^"]+)"/.exec(command) ?? /^\s*(\S+)/.exec(command)
  const program = found?.[1] ? path.win32.basename(found[1]).toLowerCase() : ''
  return program === OFFICE_PROGRAM[key as keyof typeof OFFICE_PROGRAM]
}

/** Reads one string value of the registry (`null` value: the key's default), or null. */
export type ReadRegistry = (key: string, value: string | null) => Promise<string | null>

/** The string value reg.exe prints for one key and value, or null (missing, unset, an error). */
const registryString: ReadRegistry = async (key, value) => {
  const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
  const args = ['query', key, ...(value === null ? ['/ve'] : ['/v', value])]
  try {
    const { stdout } = await run(reg, args, { windowsHide: true, timeout: 5000 })
    const found = /\sREG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(stdout)
    return found?.[1] ?? null
  } catch {
    return null
  }
}

/**
 * Whether Windows opens this type with Microsoft Office: the person's own choice (UserChoiceLatest
 * and UserChoice, every one present must be Office's), else the type's class under HKCR; and each
 * such class's open command (HKCR, which holds the per-user classes over the machine's) must start
 * WINWORD.EXE, EXCEL.EXE or POWERPNT.EXE. Anything else, an unset value or a registry that cannot
 * be read: false.
 */
export async function officeOpens(
  extension: string,
  read: ReadRegistry = registryString,
  signer: (program: string) => Promise<Signer | null> = async () => null,
): Promise<boolean> {
  return (await officeCommand(extension, read, signer)) !== null
}

/** The verified open command of `officeOpens` (the person's choice first), or null. */
export async function officeCommand(
  extension: string,
  read: ReadRegistry = registryString,
  signer: (program: string) => Promise<Signer | null> = async () => null,
): Promise<string | null> {
  const exts = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${extension}`
  const chosen = (
    await Promise.all(
      ['UserChoiceLatest', 'UserChoice'].map((key) => read(`${exts}\\${key}`, 'ProgId')),
    )
  ).filter((id): id is string => id !== null)
  const fallback = chosen.length > 0 ? null : await read(`HKCR\\${extension}`, null)
  const ids = chosen.length > 0 ? chosen : fallback === null ? [] : [fallback]
  if (!isOfficeHandler(extension, ids)) return null
  const commands = await Promise.all(
    ids.map((id) => read(`HKCR\\${id.trim()}\\shell\\open\\command`, null)),
  )
  // WINWORD.EXE and its kin by name, or a launcher Microsoft signed for Office (office-launcher.ts).
  for (const command of commands) {
    if (isOfficeCommand(extension, command)) continue
    const parts = command === null ? null : commandParts(command)
    if (command === null || !parts) return null
    if (!isOfficeLauncher(extension, command, await signer(parts.program))) return null
  }
  return commands[0] ?? null
}

/**
 * The program and arguments of a verified open command with the file in place of %1 (and %L), or
 * null when the command takes the file another way (DDE) and must go through the shell.
 */
export function commandWithFile(command: string, file: string): [string, string[]] | null {
  const words = [...command.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? '')
  const [program, ...rest] = words
  if (!program || !rest.some((word) => /%[1L]/i.test(word))) return null
  const kept = rest.filter((word) => !/^%(?:[02-9*]|u)$/i.test(word))
  if (kept.some((word) => word.includes('%') && !/^%[1L]$/i.test(word))) return null
  const args = kept.map((word) => (/^%[1L]$/i.test(word) ? file : word))
  const expand = (value: string) =>
    value.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? whole)
  return [expand(program), args]
}

const MARK = '[ZoneTransfer]\r\nZoneId=3\r\n'

/**
 * Marks a file as downloaded from the internet, the way a browser does: the NTFS stream
 * `<file>:Zone.Identifier`, always written whole as `[ZoneTransfer]` and `ZoneId=3`: nothing
 * already there is trusted or kept (a planted stream can read one way here and another to Windows).
 * True only when the stream reads back as exactly those bytes; false on any failure (a volume
 * without named streams, a read-only file, anything else), and then the file must not be opened.
 */
export async function markFromInternet(file: string): Promise<boolean> {
  const stream = `${file}:Zone.Identifier`
  try {
    // Writing a stream of a missing file would create the file: only an existing plain file.
    if (!(await lstat(file)).isFile()) return false
    await writeFile(stream, MARK)
    return (await readFile(stream, 'utf8')) === MARK
  } catch {
    return false
  }
}

/**
 * Starts a verified Office program (or its launcher) with its arguments: by its full path, no shell,
 * its window shown (`spawnCli` hides windows, which is right for command-line tools, not for Word).
 * '' once it started, else why not.
 */
/** A started program: its process id, and whether that very process still runs. */
export type Started = { pid: number; started: number; program: string; running(): boolean }

/** Our own variables, and anything that looks like a credential: never handed to Office. */
const OURS =
  /^(?:HARNESS_|VITE_|ELECTRON|NODE_|NPM_|PNPM_|YOLREN|TASTECODE|SYNTAX_|CLAUDE|CODEX|ANTHROPIC|OPENAI|GROK|XAI_|GEMINI|GOOGLE_|GH_|GITHUB_|CURSOR|OPENCODE|SABLE)|TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL/i

/** The app's environment without its own variables and credentials, for a program it starts. */
export function officeEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !OURS.test(name)))
}

/**
 * Starts a verified Office program (or its launcher) with its arguments: by its full path, no shell,
 * its window shown (`spawnCli` hides windows, which is right for command-line tools, not for Word),
 * with `officeEnvironment`. The started process, else why not.
 */
export function startProgram(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv = officeEnvironment(),
): Promise<Started | string> {
  return new Promise((resolve) => {
    if (!path.isAbsolute(program)) return resolve('not a full path')
    try {
      const child = spawn(program, args, { detached: true, stdio: 'ignore', shell: false, env })
      child.once('error', (error) => resolve(String(error)))
      child.once('spawn', () => {
        child.unref()
        const pid = child.pid
        if (pid === undefined) return resolve('no process')
        resolve({
          pid,
          started: Date.now(),
          program,
          running: () => child.exitCode === null && child.signalCode === null,
        })
      })
    } catch (error) {
      resolve(String(error))
    }
  })
}

/** Whether the file's Zone.Identifier stream is exactly the mark this file writes. */
export async function markedExactly(file: string): Promise<boolean> {
  try {
    return (await readFile(`${file}:Zone.Identifier`, 'utf8')) === MARK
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
  /** The helper script for `holdForOffice` (without it, and without a replacement, nothing is held and Office files are only shown). */
  holdScript?: string
  /** The helper script that reads a launcher's signature (office-launcher.ts); without it only WINWORD.EXE and its kin count. */
  signerScript?: string
  /** `startProgram` unless a test replaces it. */
  startProgram?: (program: string, args: string[]) => Promise<Started | string>
  /** Hears each line the hold helper reports (RM, HOLDER, RUNNING, HANDLES), for proofs. */
  onHelperLine?: (line: string) => void
  /** One line for the app's own log: when an Office hold starts and why it ends (no folder named). */
  log?: (text: string) => void
  /** Hears each process Windows reports holding the file, and whether it ended the hold (logs, proofs). */
  onHolder?: (program: string, office: boolean) => void
  /** `officeCommand` unless a test replaces it. */
  officeCommand?: (extension: string) => Promise<string | null>
  /** `markedExactly` unless a test replaces it. */
  markedExactly?: (file: string) => Promise<boolean>
  /** `holdForOffice` unless a test replaces it. */
  holdForOffice?: (file: string) => Promise<OfficeHold | null>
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
  if (opensForLooking(real)) return (await deps.openPath(real)) === '' ? '' : 'failed'
  // An Office document: only for Microsoft Office, and marked as downloaded on its real path
  // first, so Office opens it in Protected View. No mark, no open. A file with a second name (a
  // hard link) may be one outside the chat's folder: never marked.
  if (now.nlink !== 1n) return show()
  const { signerScript } = deps
  const signer = signerScript
    ? (program: string) => readSigner(program, signerScript)
    : async () => null
  // The verified open command: started directly below where it takes the file as %1, so the
  // program that opens is the one checked here (ShellExecute may pick another or ask).
  let command: string | null = null
  if (deps.officeOpens) {
    if (!(await deps.officeOpens(lastExtension(real)))) return show()
  } else {
    command = await (
      deps.officeCommand ?? ((extension: string) => officeCommand(extension, undefined, signer))
    )(lastExtension(real))
    // A command that takes the file another way (DDE, as Excel Starter's) would go through the
    // shell, which may ask which program to use: for a marked file, only shown in its folder.
    if (command !== null && commandWithFile(command, real) === null) {
      // Office Starter's Excel: its own launcher form, verified like any launcher (office-launcher.ts).
      const derived = starterCommand(lastExtension(real), command)
      const parts = derived === null ? null : commandParts(derived)
      command =
        derived !== null &&
        parts !== null &&
        isOfficeLauncher(lastExtension(real), derived, await signer(parts.program))
          ? derived
          : null
    }
    if (command === null || commandWithFile(command, real) === null) return show()
  }
  // The program the app starts (a launcher such as Office Starter's cvh.exe), once it is started.
  let launcher: Started | null = null
  if (!(await (deps.markFromInternet ?? markFromInternet)(real))) return show()
  // Held still by Windows from here until Office has it open (office-hold.ts): nothing can delete,
  // rename or replace the file, rename its folder or touch the mark. The last checks run while it
  // is held, so the file they pass is the file Office opens. No hold, no open.
  const hold = await (
    deps.holdForOffice ??
    ((held: string) => {
      const { holdScript } = deps
      if (!holdScript) return Promise.resolve(null)
      // Lets go once Office has the document open: its own program signed by Microsoft, or the
      // Starter program of the file's type that descends (by id and start time) from the verified
      // launcher the app started for this file, while it runs. Office Starter's WINWORDC.EXE lives
      // on a virtual drive whose files cannot be read from outside, so its signature cannot be.
      const extension = lastExtension(held)
      const fromLauncher = (program: string, chain: Ancestry) => {
        const started = launcher
        return (
          !!started &&
          isLaunchedOffice(extension, program) &&
          (descendsFrom(chain, started) || descendsFromImage(chain, started.program))
        )
      }
      return holdForOffice(
        held,
        holdScript,
        async (program, chain) => {
          const office =
            fromLauncher(program, chain) ||
            isOfficeHolder(extension, program, await signer(program))
          deps.onHolder?.(program, office)
          return office
        },
        HOLD_CEILING_MS,
        {
          // Office Starter runs in App-V, where Windows did not report it as a holder in the real
          // runs: a Starter program from the verified launcher ends the hold once the helper finds
          // this very file among its handles (by file identity, never by name or a clock).
          isStarter: fromLauncher,
          watch: [...starterNames(extension), ...officeNames(extension)],
          onEvent: (event) => {
            if ('end' in event) deps.log?.(holdEndText(extension, event.end))
            else deps.onHelperLine?.(event.line)
          },
        },
      )
    })
  )(real)
  if (!hold) {
    deps.log?.(`Office hold on a ${lastExtension(real)} could not start: shown in its folder`)
    return show()
  }
  deps.log?.(`Office hold on a ${lastExtension(real)} started`)
  try {
    const again = await realpath(file)
    await projectFilePath(again, projectRootValue)
    const held = await lstat(real, { bigint: true })
    const ok =
      again === real &&
      held.isFile() &&
      held.nlink === 1n &&
      held.ino === now.ino &&
      held.dev === now.dev &&
      (await (deps.markedExactly ?? markedExactly)(real))
    if (!ok) {
      hold.release()
      return show()
    }
  } catch (error) {
    hold.release()
    throw error
  }
  const direct = command === null ? null : commandWithFile(command, real)
  const opened = await (
    direct
      ? (deps.startProgram ?? startProgram)(...direct).then((started) => {
          if (typeof started === 'string') return started
          launcher = started
          return ''
        })
      : deps.openPath(real)
  ).catch(() => 'failed')
  if (opened !== '') {
    hold.release()
    return 'failed'
  }
  hold.opened()
  return ''
}

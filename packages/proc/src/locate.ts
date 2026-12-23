import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { desktopPath } from './desktop-path.js'

/**
 * Finding a program on PATH. cli.ts, kill.ts and git.ts start what is found here.
 *
 * Programs are started in folders the user merely opened, and those hold files the user
 * never looked at. So a program's name is never left to the system to look up: Windows
 * tries the working folder before PATH, and every system resolves a relative or empty PATH
 * entry inside the working folder. A program is found here, on absolute PATH entries
 * outside the opened folder, and started by its full path.
 */

/** Whether `folder` is `inside` or one of the folders above it. */
function holds(folder: string, inside: string): boolean {
  const style = process.platform === 'win32' ? path.win32 : path.posix
  // macOS volumes tell names apart without case; path.win32 already compares that way.
  const same = (value: string) => (process.platform === 'darwin' ? value.toLowerCase() : value)
  const relative = style.relative(same(folder), same(inside))
  return relative !== '..' && !relative.startsWith(`..${style.sep}`) && !style.isAbsolute(relative)
}

/** `folder` as it was opened, and by its own name when that was a link or a short name. */
function spellings(folder: string): string[] {
  try {
    return [...new Set([folder, realpathSync.native(folder)])]
  } catch {
    return [folder]
  }
}

/**
 * The PATH entries a program may be started from: absolute ones, and none inside `outside`,
 * the folder the program is about to run in. A folder that holds the user's home (the home
 * folder or a whole drive opened as a project) keeps its entries, or no tool the user
 * installed for themselves could start there.
 */
export function programFolders(searchPath: string, outside?: string): string[] {
  const windows = process.platform === 'win32'
  const style = windows ? path.win32 : path.posix
  const opened = outside ? spellings(outside) : []
  const project = opened.some((folder) => holds(folder, homedir())) ? [] : opened
  return searchPath
    .split(style.delimiter)
    .map((entry) => (windows ? entry.replace(/^"|"$/g, '') : entry))
    .filter(
      (entry) =>
        // `\\tools` and `C:tools` depend on the current drive and folder.
        (windows ? /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(entry) : style.isAbsolute(entry)) &&
        !project.some((folder) => holds(folder, entry)),
    )
}

/** Windows' own folder of system programs, whatever PATH says. */
function systemFolder(): string {
  return path.win32.join(process.env['SystemRoot'] || 'C:\\Windows', 'System32')
}

/**
 * The full path of a program that comes with the system: `taskkill`, `cmd` and the like on
 * Windows, from its system folder; `ps` or `open` elsewhere, from PATH.
 */
export function systemProgram(name: string): string {
  if (process.platform !== 'win32') return resolveExecutable(name) ?? `/usr/bin/${name}`
  return path.win32.join(systemFolder(), /\.\w+$/.test(name) ? name : `${name}.exe`)
}

/**
 * What to start for `command`. One that names a folder is the caller's own choice and stays.
 * A bare name becomes the full path PATH has for it. When PATH has none the answer is the
 * path it would have among the system's programs, so the start fails with ENOENT there and
 * never falls back to a file in the working folder.
 */
export function programFile(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
  outside?: string,
): string {
  if (process.platform !== 'win32') {
    if (command.includes('/')) return command
    return findOnPath(command, environment.PATH ?? '', outside) ?? `/usr/bin/${command}`
  }
  if (/[\\/]/.test(command)) return command
  return (
    resolveWindowsExecutable(command, nativeOnly(environment), outside) ??
    path.win32.join(systemFolder(), command)
  )
}

/**
 * The environment to look up a program with that is started without a shell: only a .com or
 * .exe can be, so a .cmd or .bat of the same name does not count.
 */
export function nativeOnly(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform !== 'win32') return environment
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(environment))
    if (key.toUpperCase() !== 'PATHEXT') env[key] = value
  env['PATHEXT'] = '.COM;.EXE'
  return env
}

// The same few CLIs start dozens of times a session, and one PATH × PATHEXT walk
// is hundreds of synchronous stats (35-77 ms measured) on the server's only
// thread. A found command costs one stat to reuse. A missing one is looked up
// again after a few seconds, so a CLI installed meanwhile shows up.
const FOUND_COMMAND_TTL_MS = 5 * 60_000
const MISSING_COMMAND_TTL_MS = 5_000
const COMMAND_CACHE_LIMIT = 256
const commandCache = new Map<string, { path: string | undefined; expiresAt: number }>()

/** Forget every command lookup, for example after an install or update finished. */
export function invalidateCommandCache(): void {
  commandCache.clear()
  folderListings.clear()
}

type WindowsLookup = { key: string; candidates: () => Generator<string> }

function windowsLookup(
  command: string,
  environment: NodeJS.ProcessEnv,
  outside: string | undefined,
): WindowsLookup {
  const envValue = (name: string) =>
    Object.entries(environment).find(([key]) => key.toUpperCase() === name)?.[1]
  const pathExt = envValue('PATHEXT') ?? '.COM;.EXE;.BAT;.CMD'
  // A command that names a directory is looked for from the working folder; a bare one on
  // PATH only, where a checked-in `git.cmd` must not shadow the real tool.
  const directories = /[\\/]/.test(command)
    ? [outside ?? process.cwd()]
    : programFolders(envValue('PATH') ?? '', outside)
  return {
    key: [command, pathExt, ...directories].join('\0'),
    candidates: () => windowsCandidates(command, directories, pathExt),
  }
}

function cachedLookup(key: string): { path: string | undefined } | undefined {
  const cached = commandCache.get(key)
  return cached && cached.expiresAt > Date.now() ? cached : undefined
}

function rememberLookup(key: string, found: string | undefined): string | undefined {
  // Re-inserting keeps the oldest lookup first for the size limit below.
  commandCache.delete(key)
  commandCache.set(key, {
    path: found,
    expiresAt: Date.now() + (found ? FOUND_COMMAND_TTL_MS : MISSING_COMMAND_TTL_MS),
  })
  if (commandCache.size > COMMAND_CACHE_LIMIT) {
    const oldest = commandCache.keys().next().value
    if (oldest !== undefined) commandCache.delete(oldest)
  }
  return found
}

export function resolveWindowsExecutable(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
  outside?: string,
): string | undefined {
  const lookup = windowsLookup(command, environment, outside)
  const cached = cachedLookup(lookup.key)
  if (cached && (cached.path === undefined || isFile(cached.path))) return cached.path
  for (const candidate of lookup.candidates()) {
    // Match Windows PATH/PATHEXT order without launching the candidate.
    if (isFile(candidate)) return rememberLookup(lookup.key, candidate)
  }
  return rememberLookup(lookup.key, undefined)
}

/**
 * The same lookup without blocking the event loop. One directory listing per
 * PATH entry replaces hundreds of stats, and a burst of lookups shares them.
 */
export async function resolveWindowsExecutableAsync(
  command: string,
  environment: NodeJS.ProcessEnv,
  outside?: string,
): Promise<string | undefined> {
  const lookup = windowsLookup(command, environment, outside)
  const cached = cachedLookup(lookup.key)
  if (cached && (cached.path === undefined || (await isFileAsync(cached.path)))) {
    return cached.path
  }
  const candidates = [...lookup.candidates()]
  const folder = (candidate: string) => path.win32.dirname(candidate).toLowerCase()
  const folders = [...new Set(candidates.map(folder))]
  const listings = new Map(
    await Promise.all(folders.map(async (name) => [name, await folderNames(name)] as const)),
  )
  for (const candidate of candidates) {
    const names = listings.get(folder(candidate))
    if (!names?.has(path.win32.basename(candidate).toLowerCase())) continue
    if (await isFileAsync(candidate)) return rememberLookup(lookup.key, candidate)
  }
  return rememberLookup(lookup.key, undefined)
}

/** Every path to try for `command`, in the order of `directories`, then PATHEXT. */
function* windowsCandidates(
  command: string,
  directories: readonly string[],
  pathExt: string,
): Generator<string> {
  const extensions = path.win32.extname(command) ? [''] : pathExt.split(';')
  for (const directory of directories) {
    for (const extension of extensions) {
      yield path.win32.resolve(directory, command + extension)
    }
  }
}

// Detection asks for a dozen commands at once; they share one listing per folder.
const FOLDER_LISTING_TTL_MS = 2_000
const folderListings = new Map<string, { names: Promise<Set<string> | undefined>; at: number }>()

function folderNames(folder: string): Promise<Set<string> | undefined> {
  const cached = folderListings.get(folder)
  if (cached && Date.now() - cached.at < FOLDER_LISTING_TTL_MS) return cached.names
  if (folderListings.size > COMMAND_CACHE_LIMIT) folderListings.clear()
  const names = readdir(folder).then(
    (entries) => new Set(entries.map((entry) => entry.toLowerCase())),
    () => undefined,
  )
  folderListings.set(folder, { names, at: Date.now() })
  return names
}

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

export function isFileAsync(candidate: string): Promise<boolean> {
  return stat(candidate).then(
    (entry) => entry.isFile(),
    () => false,
  )
}

/** Where macOS or Linux has `command`, on the desktop-safe PATH. */
export function resolveExecutable(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
  outside?: string,
): string | undefined {
  if (command.includes(path.sep)) return isExecutable(command) ? command : undefined
  return findOnPath(command, desktopPath(environment.PATH ?? '', { env: environment }), outside)
}

function findOnPath(command: string, searchPath: string, outside?: string): string | undefined {
  return programFolders(searchPath, outside)
    .map((directory) => path.join(directory, command))
    .find(isExecutable)
}

function isExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK)
    // X_OK also holds for a directory, such as one named after the CLI.
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

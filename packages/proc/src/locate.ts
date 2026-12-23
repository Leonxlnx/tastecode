import { accessSync, constants, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { desktopPath } from './desktop-path.js'

/**
 * Finding a program on PATH. cli.ts and kill.ts start what is found here.
 */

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
  cwd: string,
): WindowsLookup {
  const envValue = (name: string) =>
    Object.entries(environment).find(([key]) => key.toUpperCase() === name)?.[1]
  const searchPath = envValue('PATH') ?? ''
  const pathExt = envValue('PATHEXT') ?? '.COM;.EXE;.BAT;.CMD'
  const relative = /[\\/]/.test(command)
  return {
    // cwd only matters to a command that names a directory.
    key: [command, searchPath, pathExt, relative ? cwd : ''].join('\0'),
    candidates: () => windowsCandidates(command, searchPath, pathExt, relative, cwd),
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
  cwd = process.cwd(),
): string | undefined {
  const lookup = windowsLookup(command, environment, cwd)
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
  cwd = process.cwd(),
): Promise<string | undefined> {
  const lookup = windowsLookup(command, environment, cwd)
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

/** Every path Windows would try for `command`, in PATH, then PATHEXT, order. */
function* windowsCandidates(
  command: string,
  searchPath: string,
  pathExt: string,
  relative: boolean,
  cwd: string,
): Generator<string> {
  const extensions = path.win32.extname(command) ? [''] : pathExt.split(';')
  // A bare command is searched on PATH only, never in cwd: cwd is usually the
  // user's workspace, and a checked-in `git.cmd` must not shadow the real tool.
  // Empty PATH entries are skipped because they would resolve to cwd as well.
  const directories = relative
    ? [cwd]
    : searchPath
        .split(';')
        .map((directory) => directory.replace(/^"|"$/g, ''))
        .filter(Boolean)
  for (const directory of directories) {
    for (const extension of extensions) {
      yield path.win32.resolve(cwd, directory, command + extension)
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

export function resolveExecutable(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const candidates = command.includes(path.sep)
    ? [command]
    : desktopPath(environment.PATH ?? '', { env: environment })
        .split(path.delimiter)
        .map((directory) => path.join(directory || '.', command))

  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK)
      // X_OK also holds for a directory, such as one named after the CLI.
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // Continue in PATH order, matching normal command resolution.
    }
  }
  return undefined
}

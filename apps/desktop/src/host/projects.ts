import { existsSync, statSync } from 'node:fs'
import { lstat, mkdir, rm, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { runGit } from '@harness/proc/git'

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const isWindows = process.platform === 'win32'

export function projectsHome() {
  const home = homedir()
  const names = ['Developer', 'Projects', 'projects', 'Code', 'code', 'src', 'dev']
  const places = names.map((name) => join(home, name))
  if (isWindows) {
    const drive = `${process.env['SystemDrive'] ?? 'C:'}\\`
    places.push(
      join(home, 'source', 'repos'),
      ...['dev', 'code', 'src', 'Projects'].map((name) => join(drive, name)),
    )
  }
  const found = places.find(isFolder)
  if (found) return found
  const documents = join(home, 'Documents')
  return isFolder(documents) ? documents : home
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

const windowsRefuses = (name: string) =>
  /[<>"|?*]/.test(name) ||
  [...name].some((char) => char.charCodeAt(0) < 32) ||
  /[. ]$/.test(name) ||
  RESERVED.test(name)

function badName(name: string) {
  if (!name.trim()) return 'Give it a name.'
  if (/[/\\]/.test(name) || name.startsWith('.'))
    return 'A name can’t start with a dot or have slashes in it.'
  // On a Mac too, where the Finder shows a colon as a slash.
  if (name.includes(':')) return 'A name can’t have a : in it.'
  if (isWindows && windowsRefuses(name)) return 'Windows won’t take that name.'
  if (name.length > 120) return 'That name is too long.'
  return null
}

/** Makes a new folder, with a repository in it if asked to. Aborted, it goes again. */
export async function createProject(
  parent: string,
  name: string,
  git: boolean,
  signal?: AbortSignal,
) {
  const trimmed = name.trim()
  const why = badName(trimmed)
  if (why) return { error: why }
  if (!isAbsolute(parent) || !isFolder(parent))
    return { error: 'That place isn’t a folder.', noPlace: true }
  const made = await makeFolder(parent, trimmed)
  if ('error' in made) return made
  const { path } = made
  if (git) {
    const options = { cwd: path, timeoutMs: 10_000, ...(signal ? { signal } : {}) }
    try {
      await runGit(['init', '-b', 'main'], options)
    } catch (error) {
      if (signal?.aborted) return await undoCreate(made)
      // The project is made either way; without git it says so (Changes says how to get git).
      if (gitMissing(error))
        return { path, note: `Git isn’t installed, so ${trimmed} was made without a repository.` }
      await runGit(['init'], options).catch(() => undefined)
    }
  }
  if (signal?.aborted) return await undoCreate(made)
  return { path }
}

/** A new project called off: its repository goes, and the folder with it unless something
    else was put in there meanwhile. */
async function undoCreate(made: NewFolder) {
  if (await isStill(made)) {
    await remove(join(made.path, '.git'))
    await rmdir(made.path).catch(() => {})
  }
  return { error: 'The project was cancelled.' }
}

/** runGit's failure when there is no git to run. */
const gitMissing = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'

function nameOf(url: string) {
  return (
    url
      .replace(/\/+$/, '')
      .split(/[/:]/)
      .pop()
      ?.replace(/\.git$/, '') ?? ''
  )
}

/** A folder made here, and which one it is. */
type NewFolder = { path: string; id: string }
type Refusal = { error: string }

/** Tells a folder from a later one in the same place. The time is in it because Linux gives
    a removed folder's number out again. */
async function idOf(path: string) {
  const { dev, ino, birthtimeNs } = await lstat(path, { bigint: true })
  return `${dev}:${ino}:${birthtimeNs}`
}

async function makeFolder(parent: string, name: string): Promise<NewFolder | Refusal> {
  const path = join(parent, name)
  const taken = { error: `${name} is already there.` }
  if (existsSync(path)) return taken
  try {
    await mkdir(path)
    return { path, id: await idOf(path) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return taken
    return { error: 'The folder couldn’t be made there.' }
  }
}

const remove = (path: string) =>
  rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})

/** Whether the folder in that place is still the one made here: only that one is removed. */
const isStill = async ({ path, id }: NewFolder) => (await idOf(path).catch(() => '')) === id

/** A large repository takes as long as it takes: a clone ends only when git, which says how far
    it is all the while, has said nothing for this long. */
const CLONE_QUIET_MS = 10 * 60_000
/** A step of git's progress ("Receiving objects:  45% (9/20)", "remote: Counting objects: 7, done."). */
const PROGRESS = /^(?:remote: )?[A-Z][a-z ]+: +\d+(?:%|, done|$)/

/**
 * Clones into a new folder. An aborted clone leaves nothing behind. The folder is made here
 * and not by git, so it holds the place until git has ended (a second clone is refused it),
 * and one that is called off knows its own folder from any other that has come there since.
 */
export async function cloneProject(
  parent: string,
  url: string,
  name?: string,
  signal?: AbortSignal,
) {
  const address = url.trim()
  if (!/^(https:\/\/|git@|ssh:\/\/)[^\s]+$/.test(address))
    return { error: 'Use an https:// or git@ address.' }
  const folder = (name?.trim() || nameOf(address)).trim()
  const why = badName(folder)
  if (why) return { error: why }
  if (!isAbsolute(parent) || !isFolder(parent))
    return { error: 'That place isn’t a folder.', noPlace: true }
  const made = await makeFolder(parent, folder)
  if ('error' in made) return made
  const { path } = made
  try {
    await runGit(['clone', '--progress', '--', address, path], {
      cwd: parent,
      quietMs: CLONE_QUIET_MS,
      ...(signal ? { signal } : {}),
    })
    if (signal?.aborted) return await undoClone(made)
    return { path }
  } catch (error) {
    if (signal?.aborted) return await undoClone(made)
    // Stopped here, git had no chance to take its half away itself.
    if ((error as { timedOut?: boolean }).timedOut)
      return await undoClone(made, 'Git stopped answering, so the clone was ended. Try again.')
    // git empties a folder it was given but leaves it there. One with something in it stays:
    // git keeps a clone whose files it couldn't all write.
    if (await isStill(made)) await rmdir(path).catch(() => {})
    const lines = String((error as { stderr?: string }).stderr ?? '')
      // Progress is written over itself: each step ends with a carriage return.
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('Cloning into') && !PROGRESS.test(line))
    // git's own reason is its first fatal line; the last line can be the tail of a hint
    // ("and the repository exists.") that says nothing on its own.
    const said = lines.find((line) => line.startsWith('fatal:')) ?? lines.pop()
    return { error: said?.replace(/^fatal:\s*/, '').slice(0, 200) || 'The clone didn’t work.' }
  }
}

/** A clone called off or stopped: git has ended, and what it left goes. */
async function undoClone(made: NewFolder, error = 'The clone was cancelled.') {
  if (await isStill(made)) await remove(made.path)
  return { error }
}

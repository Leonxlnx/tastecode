import { existsSync, statSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { runGit } from './git'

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
  if (/[/\\:]/.test(name) || name === '.' || name === '..' || name.startsWith('.'))
    return 'A name can’t start with a dot or have slashes in it.'
  if (isWindows && windowsRefuses(name)) return 'Windows won’t take that name.'
  if (name.length > 120) return 'That name is too long.'
  return null
}

export async function createProject(parent: string, name: string, git: boolean) {
  const trimmed = name.trim()
  const why = badName(trimmed)
  if (why) return { error: why }
  if (!isAbsolute(parent) || !isFolder(parent)) return { error: 'That place isn’t a folder.' }
  const path = join(parent, trimmed)
  if (existsSync(path)) return { error: `${trimmed} is already there.` }
  try {
    await mkdir(path)
  } catch {
    return { error: 'The folder couldn’t be made there.' }
  }
  if (git) {
    try {
      await runGit(['init', '-b', 'main'], { cwd: path, timeout: 10_000 })
    } catch (error) {
      // The project is made either way; without git it says so (Changes says how to get git).
      if (gitMissing(error))
        return { path, note: `Git isn’t installed, so ${trimmed} was made without a repository.` }
      await runGit(['init'], { cwd: path, timeout: 10_000 }).catch(() => undefined)
    }
  }
  return { path }
}

/** runGit's failure when there is no git to run (git.ts `missing`, or execFile's own). */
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

/** Clones into a new folder. An aborted clone leaves nothing behind. */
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
  if (!isAbsolute(parent) || !isFolder(parent)) return { error: 'That place isn’t a folder.' }
  const path = join(parent, folder)
  if (existsSync(path)) return { error: `${folder} is already there.` }
  try {
    await runGit(['clone', '--', address, path], {
      cwd: parent,
      timeout: 10 * 60_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      maxBuffer: 8 << 20,
      ...(signal ? { signal } : {}),
    })
    if (signal?.aborted) return await undoClone(path)
    return { path }
  } catch (error) {
    if (signal?.aborted) return await undoClone(path)
    const lines = String((error as { stderr?: string }).stderr ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('Cloning into'))
    // git's own reason is its first fatal line; the last line can be the tail of a hint
    // ("and the repository exists.") that says nothing on its own.
    const said = lines.find((line) => line.startsWith('fatal:')) ?? lines.pop()
    return { error: said?.replace(/^fatal:\s*/, '').slice(0, 200) || 'The clone didn’t work.' }
  }
}

/** A clone called off: git has ended, and the folder was made by it (it wasn't there before). */
async function undoClone(path: string) {
  await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
  return { error: 'The clone was cancelled.' }
}

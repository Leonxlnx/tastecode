/**
 * New project: a folder made for it (with git set up, if asked), or a repository cloned.
 * Where they go by default is a usual place for code in your home folder, else Documents.
 */
import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const isWindows = process.platform === 'win32'

/**
 * Where new projects go unless you pick another folder: the usual place for code in your home
 * folder, else Documents. On Windows code is as often at the top of the system drive
 * (C:\dev), or in Visual Studio's source\repos.
 */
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

/** Names Windows won't give a file or folder, whatever follows a dot. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

/** A name Windows refuses: one of its reserved characters or a control character, a
    trailing dot or space, or a device name. */
const windowsRefuses = (name: string) =>
  /[<>"|?*]/.test(name) ||
  [...name].some((char) => char.charCodeAt(0) < 32) ||
  /[. ]$/.test(name) ||
  RESERVED.test(name)

/** Why a folder name won't do, or null. */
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
      await run('git', ['init', '-b', 'main'], { cwd: path, timeout: 10_000, windowsHide: true })
    } catch {
      // An older git without -b: plain init.
      await run('git', ['init'], { cwd: path, timeout: 10_000, windowsHide: true }).catch(
        () => undefined,
      )
    }
  }
  return { path }
}

/** The folder a repository clones into by default: the last part of its address. */
function nameOf(url: string) {
  return (
    url
      .replace(/\/+$/, '')
      .split(/[/:]/)
      .pop()
      ?.replace(/\.git$/, '') ?? ''
  )
}

export async function cloneProject(parent: string, url: string, name?: string) {
  const address = url.trim()
  // An address git takes, and never one that reads as an option.
  if (!/^(https:\/\/|git@|ssh:\/\/)[^\s]+$/.test(address))
    return { error: 'Use an https:// or git@ address.' }
  const folder = (name?.trim() || nameOf(address)).trim()
  const why = badName(folder)
  if (why) return { error: why }
  if (!isAbsolute(parent) || !isFolder(parent)) return { error: 'That place isn’t a folder.' }
  const path = join(parent, folder)
  if (existsSync(path)) return { error: `${folder} is already there.` }
  try {
    await run('git', ['clone', '--', address, path], {
      cwd: parent,
      timeout: 10 * 60_000,
      // Never stop to ask for a password: a clone that needs one fails with why.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      maxBuffer: 8 << 20,
      windowsHide: true,
    })
    return { path }
  } catch (error) {
    const said = String((error as { stderr?: string }).stderr ?? '')
      .trim()
      .split('\n')
      .filter((line) => !line.startsWith('Cloning into'))
      .pop()
    return { error: said?.replace(/^fatal:\s*/, '').slice(0, 200) || 'The clone didn’t work.' }
  }
}

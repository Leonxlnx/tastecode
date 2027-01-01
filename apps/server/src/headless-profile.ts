import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { z } from 'zod'
import type { DeviceLinkOptions } from './device-link.js'
import { isDeviceAddress } from './device-link-wire.js'
import { phoneAddresses } from './phone-access.js'

/**
 * What a host set up from a terminal keeps for itself: its key and its settings, in a folder apart
 * from the desktop app's. A server often has no keychain, so the key is a file only its user may
 * open.
 */

const KEY_FILE = 'device.key'
const CONFIG_FILE = 'host.json'
const DEFAULT_PORT = 4319
const MAX_PROJECTS = 32

/** Its text is for the terminal. It may name a local path, but never holds a key. */
export class HostProfileError extends Error {
  override name = 'HostProfileError'
}

const HostConfigSchema = z.object({
  address: z.string().refine(isDeviceAddress),
  /** Every private address this computer has; `address` is then the best of them at the start. */
  auto: z.boolean().optional(),
  port: z.number().int().min(1).max(65_535),
  name: z.string().refine(isName),
  /** Real paths, so that a link cannot lead a later start to another folder. */
  projects: z
    .array(z.string().refine((folder) => path.isAbsolute(folder)))
    .min(1)
    .max(MAX_PROJECTS),
})
export type HostConfig = z.infer<typeof HostConfigSchema>

export function hostFolder(env: NodeJS.ProcessEnv): string {
  const chosen = env['SYNTAX_HOST_HOME']
  return chosen ? path.resolve(chosen) : path.join(os.homedir(), '.syntax', 'host')
}

/**
 * Makes the folder, or checks the one that is there. Must run before anything else creates it: the
 * database and its lease would make one that other users can open, and that is refused here.
 */
export function prepareHostFolder(folder: string): void {
  if (hasFolder(folder)) return
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // Someone else may have been first.
  hasFolder(folder)
}

/** A damaged or exposed key is an error, never a missing one: that would make a new identity. */
export function hostKeys(folder: string): DeviceLinkOptions['keys'] {
  const file = path.join(folder, KEY_FILE)
  return {
    get() {
      const key = readPrivate(folder, KEY_FILE)
      if (key !== undefined && !isKey(key)) {
        throw new HostProfileError(
          `The device key in ${file} is damaged. Restore it, or remove it and link your computers again.`,
        )
      }
      return key
    },
    set(key) {
      if (!isKey(key)) throw new HostProfileError('This is not a device key.')
      prepareHostFolder(folder)
      try {
        writeNew(file, key)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        throw new HostProfileError(`${file} already exists and was not replaced.`)
      }
    },
  }
}

export function readHostConfig(folder: string): HostConfig | undefined {
  const text = readPrivate(folder, CONFIG_FILE)
  if (text === undefined) return undefined
  try {
    return HostConfigSchema.parse(JSON.parse(text))
  } catch {
    throw new HostProfileError(
      `The host settings in ${path.join(folder, CONFIG_FILE)} are not valid. Correct or remove them.`,
    )
  }
}

export function saveHostConfig(folder: string, config: HostConfig): void {
  const checked = HostConfigSchema.safeParse(config)
  if (!checked.success) throw new HostProfileError('These host settings are not valid.')
  prepareHostFolder(folder)
  const file = path.join(folder, CONFIG_FILE)
  const temporary = `${file}.${randomUUID()}.tmp`
  writeNew(temporary, `${JSON.stringify(checked.data, null, 2)}\n`)
  try {
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

export type HostStart = { config: HostConfig; invite: boolean; allowControl: boolean }

/** What each flag needs after it. The ones without are on when given. */
const FLAGS = new Map([
  ['--listen', 'a private IP address of this computer, or auto'],
  ['--port', 'a port number from 1 to 65535'],
  ['--name', 'a name of up to 80 plain characters'],
  ['--project', 'a project folder'],
  ['--invite', undefined],
  ['--allow-control', undefined],
])

/** `args` come after `start`. What they leave out comes from `saved`, then from this computer. */
export function parseHostStart(args: string[], saved?: HostConfig): HostStart {
  const given = new Map<string, string[]>()
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index] ?? ''
    if (!FLAGS.has(flag)) throw new HostProfileError(`Unknown argument: ${flag || '(empty)'}`)
    const earlier = given.get(flag)
    if (earlier && flag !== '--project') {
      throw new HostProfileError(`${flag} may only be given once.`)
    }
    if (FLAGS.get(flag) === undefined) {
      given.set(flag, [])
      continue
    }
    index += 1
    const value = args[index]
    if (!value?.trim() || value.startsWith('-')) throw needs(flag)
    given.set(flag, [...(earlier ?? []), value])
  }

  const listen = given.get('--listen')?.[0]
  const wanted = listen ?? (saved?.auto ? 'auto' : saved?.address) ?? 'auto'
  const found = chooseAddress(wanted)
  const local = found.startsWith('127.')
  // Started before its network is up, as after a reboot: it waits for it.
  const waits = local && wanted === 'auto' && saved?.auto === true
  return {
    config: {
      address: waits ? saved.address : found,
      // Never had a network to be reached on: it stays on this computer alone.
      ...(wanted === 'auto' && (waits || !local) ? { auto: true } : {}),
      port: choosePort(given.get('--port')?.[0]) ?? saved?.port ?? DEFAULT_PORT,
      name: chooseName(given.get('--name')?.[0]) ?? saved?.name ?? computerName(),
      projects: chooseProjects(given.get('--project'), saved?.projects),
    },
    invite: given.has('--invite'),
    allowControl: given.has('--allow-control'),
  }
}

function needs(flag: string): HostProfileError {
  return new HostProfileError(`${flag} needs ${FLAGS.get(flag)}.`)
}

function chooseAddress(value: string): string {
  if (value === 'auto') return ownAddress()
  if (!isDeviceAddress(value)) throw needs('--listen')
  return value
}

/** Networks of containers and virtual machines, whose addresses no other computer can reach. */
const VIRTUAL_NETWORK =
  /^(?:br-|bridge1\d\d$|cni|docker|flannel|lxcbr|lxdbr|podman|veth|virbr|vmnet|vEthernet \((?:WSL|Default Switch))/

function ownAddress(): string {
  const found = phoneAddresses(
    Object.fromEntries(
      Object.entries(os.networkInterfaces()).filter(([name]) => !VIRTUAL_NETWORK.test(name)),
    ),
  )
  const best =
    found.find(({ kind }) => kind === 'tailscale') ?? found.find(({ kind }) => kind === 'lan')
  return best?.host ?? '127.0.0.1'
}

function choosePort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const port = /^\d{1,5}$/.test(value) ? Number(value) : 0
  if (port < 1 || port > 65_535) throw needs('--port')
  return port
}

function chooseName(value: string | undefined): string | undefined {
  const name = value?.trim()
  if (name !== undefined && !isName(name)) throw needs('--name')
  return name
}

function computerName(): string {
  const name = os.hostname().slice(0, 80)
  return isName(name) ? name : 'Computer'
}

function chooseProjects(named: string[] | undefined, saved: string[] | undefined): string[] {
  if (!named && saved) {
    for (const project of saved) {
      if (realFolder(project) !== project) {
        throw new HostProfileError(
          `${project} now leads to another folder. Choose the projects again with --project.`,
        )
      }
    }
    return [...saved]
  }
  const projects = [...new Set((named ?? ['.']).map(realFolder))]
  if (projects.length > MAX_PROJECTS) {
    throw new HostProfileError(`A host can share up to ${MAX_PROJECTS} projects.`)
  }
  return projects
}

function realFolder(folder: string): string {
  try {
    const real = realpathSync.native(path.resolve(folder))
    if (statSync(real).isDirectory()) return real
  } catch {
    // Missing or closed to this user: neither can be shared.
  }
  throw new HostProfileError(
    `The project folder ${folder} does not exist or cannot be opened. Choose the projects with --project.`,
  )
}

/** Control and direction characters could make one computer's name read as another's. */
function isName(name: string): boolean {
  return name.length > 0 && name.length <= 80 && name.trim() === name && !/\p{C}/u.test(name)
}

function isKey(value: string): boolean {
  const key = Buffer.from(value, 'base64url')
  return key.length === 32 && key.toString('base64url') === value
}

function hasFolder(folder: string): boolean {
  // Resolved: with a slash at its end, a link would be followed.
  const stats = lstatSync(path.resolve(folder), { throwIfNoEntry: false })
  if (!stats) return false
  if (!stats.isDirectory()) {
    throw new HostProfileError(`${folder} must be a folder, not a file or a link.`)
  }
  requirePrivate(stats, folder, '700')
  return true
}

function readPrivate(folder: string, name: string): string | undefined {
  if (!hasFolder(folder)) return undefined
  const file = path.join(folder, name)
  const found = lstatSync(file, { throwIfNoEntry: false })
  if (!found) return undefined
  if (!found.isFile()) throw new HostProfileError(`${file} must be a file, not a folder or a link.`)
  // Windows has neither of the last two flags, and there they count as 0.
  const descriptor = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    requirePrivate(fstatSync(descriptor), file, '600')
    return readFileSync(descriptor, 'utf8')
  } finally {
    closeSync(descriptor)
  }
}

/**
 * Windows reports neither the owner nor who else may open something. There the default folder is
 * private because the user's own profile is; a SYNTAX_HOST_HOME elsewhere is up to the user.
 */
function requirePrivate(stats: Stats, location: string, mode: string): void {
  if (!process.getuid) return
  if (stats.uid !== process.getuid()) {
    throw new HostProfileError(`${location} belongs to another user.`)
  }
  if ((stats.mode & 0o077) !== 0) {
    throw new HostProfileError(
      `Other users can open ${location}. If none of them did, run: chmod ${mode} "${location}"`,
    )
  }
}

/** Fails if anything has the name already, a link included. */
function writeNew(file: string, text: string): void {
  const descriptor = openSync(file, 'wx', 0o600)
  try {
    writeFileSync(descriptor, text)
    fsyncSync(descriptor)
  } catch (error) {
    rmSync(file, { force: true })
    throw error
  } finally {
    closeSync(descriptor)
  }
}

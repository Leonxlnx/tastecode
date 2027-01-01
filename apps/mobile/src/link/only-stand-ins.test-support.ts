/// <reference types="node" />
import { createRequire, syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { promisify } from 'node:util'

/**
 * A whole server in a test would find the agents installed on the computer it runs on and start
 * them, signed in as whoever works there. After this, this process can start a program of `root`
 * (the stand-ins), Node itself and a few tools of the system, and nothing else. To the server the
 * others look as if they were not installed. What was started is kept, so that a test can look.
 */
const TOOLS = /^(?:git|taskkill|tasklist|ps|sh|uname)(?:\.exe)?$/i
/** How the server sees which processes are its own on Windows. It only reads. */
const PROCESS_LIST = /-Command Get-CimInstance Win32_Process\b/
/** On Windows a program that is a script is started through the command line. */
const SHELL = /^cmd(?:\.exe)?$/i
const PROGRAM = /[^\s"'^]+\.(?:cmd|bat|exe|ps1|com)\b/gi

type Starter = ((...args: unknown[]) => unknown) & { [promisify.custom]?: Starter }

export function onlyStandIns(root: string) {
  const require = createRequire(import.meta.url)
  const children = require('node:child_process') as Record<string, Starter>
  const refused: string[] = []
  const started: string[] = []
  const inside = (file: string) => {
    const from = path.relative(root, path.resolve(file))
    return from !== '' && !from.startsWith('..') && !path.isAbsolute(from)
  }
  const allowed = (file: string, args: readonly string[]) => {
    const name = path.basename(file)
    if (path.isAbsolute(file) && (inside(file) || file === process.execPath)) return true
    if (TOOLS.test(name)) return true
    if (/^powershell\.exe$/i.test(name)) return PROCESS_LIST.test(args.join(' '))
    if (!SHELL.test(name)) return false
    // Every program its line names has to be one of ours, and it has to name one.
    const named = args.join(' ').replaceAll('^', '').match(PROGRAM) ?? []
    return named.length > 0 && named.every((one) => inside(one) || one === process.execPath)
  }
  const check = (file: string, args: readonly string[]) => {
    const line = [file, ...args].join(' ')
    if (allowed(file, args)) return void started.push(line)
    refused.push(line)
    throw Object.assign(new Error(`spawn ${file} ENOENT (only stand-ins may run here)`), {
      code: 'ENOENT',
    })
  }
  const list = (args: unknown) => (Array.isArray(args) ? (args as string[]) : [])
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync'] as const) {
    const real = children[name]!
    const whole = real[promisify.custom]
    const guard: Starter = (file, ...rest) => {
      check(String(file), list(rest[0]))
      return real(file, ...rest)
    }
    if (whole)
      guard[promisify.custom] = async (file, ...rest) => {
        check(String(file), list(rest[0]))
        return whole(file, ...rest)
      }
    children[name] = guard
  }
  // A line for a shell, or a process of its own that would not be held to this.
  for (const name of ['exec', 'execSync', 'fork'] as const)
    children[name] = (command) => {
      refused.push(String(command))
      throw new Error(`Only stand-ins may run here: ${String(command)}`)
    }
  syncBuiltinESMExports()

  // Nor may it reach the system's own store of secrets.
  const loader = require('node:module') as { _load: (id: string, ...rest: unknown[]) => unknown }
  const load = loader._load
  loader._load = (id, ...rest) => {
    if (/keyring|node-pty/.test(id)) {
      refused.push(`load ${id}`)
      throw new Error(`${id} is not for a test`)
    }
    return load(id, ...rest)
  }
  return { refused, started }
}

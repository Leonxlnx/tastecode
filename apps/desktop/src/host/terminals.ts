/** The Terminal panel's shells: which program they run and where they open. */
import { lstatSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { IPty, spawn as Spawn } from 'node-pty'
import { PRODUCT_NAME } from '@harness/contracts/product'
import { programFolders, systemProgram } from '@harness/proc/locate'

const isWindows = process.platform === 'win32'

export function terminalShell(): string {
  if (!isWindows) return process.env['SHELL'] ?? '/bin/bash'
  // By its full path: the terminal opens in a project, where a name could be a file of it.
  const newest = programFolders(process.env['PATH'] ?? '')
    .map((dir) => join(dir, 'pwsh.exe'))
    .find((file) => {
      try {
        lstatSync(file)
        return true
      } catch {
        return false
      }
    })
  return newest ?? systemProgram('WindowsPowerShell\\v1.0\\powershell')
}

export const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Where a terminal opens, and its size. Without a folder it opens at home. */
export type TerminalPlace = { cwd?: string | undefined; cols: number; rows: number }

/** The terminal, or why there is none, in words for its pane. */
export type OpenedTerminal = { term: IPty } | { problem: string }

export class TerminalShells {
  readonly #spawn: typeof Spawn
  readonly #look: () => string
  /** The shell's program, looked up once and again when it does not start. */
  shell: string

  constructor(spawn: typeof Spawn, look: () => string = terminalShell) {
    this.#spawn = spawn
    this.#look = look
    this.shell = look()
  }

  open(place: TerminalPlace): OpenedTerminal {
    // Never somewhere else without a word: what is typed is meant for that folder.
    if (place.cwd && !isFolder(place.cwd))
      return { problem: `This folder no longer exists: ${place.cwd}` }
    try {
      return { term: this.#start(place) }
    } catch {
      // Its program was removed or moved while the app ran, or the system had none to give.
      this.shell = this.#look()
    }
    try {
      return { term: this.#start(place) }
    } catch (error) {
      console.error('[host] terminal did not start', error)
      const reason = error instanceof Error ? error.message : String(error)
      return { problem: `The terminal couldn’t start: ${reason}` }
    }
  }

  #start({ cwd, cols, rows }: TerminalPlace): IPty {
    return this.#spawn(this.shell, isWindows ? ['-NoLogo'] : ['-l'], {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: cwd || homedir(),
      env: { ...process.env, TERM_PROGRAM: PRODUCT_NAME },
    })
  }
}

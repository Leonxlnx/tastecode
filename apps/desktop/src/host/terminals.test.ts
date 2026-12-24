import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, type IPty, type spawn as Spawn } from 'node-pty'
import type { Processes } from '@harness/proc/terminal-processes'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { terminalCommand } from './scripts'
import { TerminalEnds, TerminalShells, windowsBuild } from './terminals'

let exit = () => {}
const term = {
  onExit: (listener: () => void) => {
    exit = listener
    return { dispose: () => {} }
  },
} as unknown as IPty
const size = { cols: 80, rows: 24 }

afterEach(() => vi.restoreAllMocks())

describe('opening a terminal', () => {
  it('opens in the folder it is given, and at home without one', () => {
    const spawn = vi.fn(() => term)
    const shells = new TerminalShells(spawn as unknown as typeof Spawn, () => 'shell')
    expect(shells.open({ ...size, cwd: tmpdir() })).toEqual({ term })
    expect(shells.open(size)).toEqual({ term })
    const cwds = spawn.mock.calls.map((call) => (call as unknown as [0, 0, { cwd: string }])[2].cwd)
    expect(cwds).toEqual([tmpdir(), homedir()])
  })

  it('runs a script in place of a shell, with the same surroundings', () => {
    const spawn = vi.fn((_file: string, _args: string[] | string, _how: { env: object }) => term)
    const shells = new TerminalShells(spawn as unknown as typeof Spawn, () => 'shell')
    expect(shells.open({ ...size, cwd: tmpdir(), run: 'pnpm run dev' })).toEqual({ term })
    shells.open({ ...size, cwd: tmpdir() })
    const [script, shell] = spawn.mock.calls
    expect(script!.slice(0, 2)).toEqual(terminalCommand('pnpm run dev', 'shell'))
    expect(script![2]).toEqual(shell![2])
  })

  it('knows the terminals in a folder until they end', () => {
    const folder = mkdtempSync(join(tmpdir(), 'terminals-'))
    try {
      mkdirSync(join(folder, 'app', 'web'), { recursive: true })
      mkdirSync(join(folder, 'app-two'))
      const shells = new TerminalShells(vi.fn(() => term) as unknown as typeof Spawn, () => 'shell')
      shells.open({ ...size, cwd: join(folder, 'app', 'web') })
      expect(shells.within(join(folder, 'app'))).toEqual([term])
      expect(shells.within(join(folder, 'app', 'web'))).toEqual([term])
      expect(shells.within(join(folder, 'app-two'))).toEqual([])
      expect(shells.within(join(folder, 'app', 'web', 'src'))).toEqual([])
      exit()
      expect(shells.within(folder)).toEqual([])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('says that its folder is gone instead of opening somewhere else', () => {
    const spawn = vi.fn(() => term)
    const shells = new TerminalShells(spawn as unknown as typeof Spawn, () => 'shell')
    const gone = join(tmpdir(), 'no-such-folder-here')
    expect(shells.open({ ...size, cwd: gone })).toEqual({
      problem: `This folder no longer exists: ${gone}`,
    })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('looks its shell up again when it does not start', () => {
    const found = ['C:\\old\\pwsh.exe', 'C:\\new\\pwsh.exe']
    const spawn = vi.fn((file: string) => {
      if (file.includes('old')) throw new Error('File not found: ')
      return term
    })
    const shells = new TerminalShells(spawn as unknown as typeof Spawn, () => found.shift()!)
    expect(shells.open(size)).toEqual({ term })
    expect(shells.shell).toBe('C:\\new\\pwsh.exe')
  })

  it('says why when no shell starts', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const spawn = vi.fn(() => {
      throw new Error('Cannot launch conpty')
    })
    const shells = new TerminalShells(spawn as unknown as typeof Spawn, () => 'shell')
    expect(shells.open(size)).toEqual({
      problem: 'The terminal couldn’t start: Cannot launch conpty',
    })
    expect(spawn).toHaveBeenCalledTimes(2)
  })
})

it('reads the build of Windows, and none elsewhere', () => {
  expect(windowsBuild('win32', '10.0.26100')).toBe(26100)
  expect(windowsBuild('win32', '10.0')).toBeUndefined()
  expect(windowsBuild('darwin', '25.1.0')).toBeUndefined()
})

/** A shell (pid 500) with a program (group 501) in front, and what each signal ends. */
function machine(ends: { hangup?: boolean; terminate?: boolean }) {
  let shell = true
  let front = true
  const signals: string[] = []
  const row = (pid: number, parent: number) => ({
    pid,
    parent,
    group: pid,
    foreground: 501,
    session: '500',
    leader: pid === 500,
    zombie: false,
  })
  const rows = () => [
    ...(shell ? [row(500, process.pid)] : []),
    ...(front ? [row(501, 500)] : []),
    { ...row(777, 1), session: '777' },
  ]
  const processes: Processes = {
    inspect: (pids) => rows().filter((one) => pids.includes(one.pid)),
    list: async () => rows(),
    signal: (group, signal) => {
      signals.push(`${signal} ${group}`)
      if (signal === 'SIGKILL' || ends.terminate) front = false
    },
  }
  const term = {
    pid: 500,
    kill: (signal?: string) => {
      signals.push(`${signal ?? 'SIGHUP'} shell`)
      shell = false
      if (ends.hangup) front = false
    },
  } as IPty
  return { processes, term, signals }
}

describe('ending a terminal off Windows', () => {
  it('hangs up, and that is all for a program that ends with it', async () => {
    const { processes, term, signals } = machine({ hangup: true })
    await new TerminalEnds(processes, 'linux').end(term)
    expect(signals).toEqual(['SIGHUP shell'])
  })

  it('asks a program that ignores the hangup to end', async () => {
    const { processes, term, signals } = machine({ terminate: true })
    await new TerminalEnds(processes, 'linux').end(term)
    expect(signals).toEqual(['SIGHUP shell', 'SIGTERM 501'])
  }, 20_000)

  it('ends what is still ending within the time a quit has', async () => {
    const { processes, term, signals } = machine({})
    const ends = new TerminalEnds(processes, 'linux')
    void ends.end(term)
    const began = performance.now()
    await ends.quit()
    expect(signals).toEqual(['SIGHUP shell', 'SIGTERM 501', 'SIGKILL 501'])
    // Far less than the seven seconds of a closed pane.
    expect(performance.now() - began).toBeLessThan(5_000)
  })

  it.skipIf(process.platform === 'win32')(
    'ends a real program that ignores the hangup',
    async () => {
      const term = spawn('/bin/sh', ['-c', "trap '' HUP; echo up; sleep 60"], {
        cols: 80,
        rows: 24,
        cwd: tmpdir(),
      })
      const exited = new Promise<void>((resolve) => term.onExit(() => resolve()))
      await new Promise<void>((resolve) => {
        const heard = term.onData((data) => {
          if (!data.includes('up')) return
          heard.dispose()
          resolve()
        })
      })
      const ends = new TerminalEnds()
      void ends.end(term)
      await ends.quit()
      await exited
      expect(() => process.kill(term.pid, 0)).toThrow()
    },
    20_000,
  )
})

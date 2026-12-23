import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IPty, spawn as Spawn } from 'node-pty'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalShells } from './terminals'

const term = {} as IPty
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

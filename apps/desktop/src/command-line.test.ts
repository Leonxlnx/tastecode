import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { commandLineAnswer } from './command-line.js'

describe('a start that only asks something', () => {
  it('is answered with the version', () => {
    expect(commandLineAnswer(['--version'], '0.6.4')).toBe('0.6.4')
    expect(commandLineAnswer(['-v'], '0.6.4')).toBe('0.6.4')
    // From source the app's folder comes first.
    expect(commandLineAnswer(['C:\\repo\\apps\\desktop', '--version'], '0.6.4')).toBe('0.6.4')
  })

  it('is answered with one line of help', () => {
    for (const flag of ['--help', '-h'])
      expect(commandLineAnswer([flag], '0.6.4')).toMatch(/^\S+ 0\.6\.4\. [^\n]+$/)
  })

  it('is no other start', () => {
    // An update's restart, a start with a Chromium switch, one from a shortcut.
    for (const args of [[], ['--updated'], ['--v=1', '--disable-gpu'], ['--versions']])
      expect(commandLineAnswer(args, '0.6.4')).toBeUndefined()
  })
})

describe('the main process', () => {
  const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
  const first = main.indexOf('const answer = commandLineAnswer(')
  const end = main.indexOf('\napplyDesktopPath()', first)

  function start(...args: string[]) {
    const process = {
      argv: ['app', ...args],
      stdout: { write: vi.fn() },
      exit: vi.fn(() => {
        throw new Error('exited')
      }),
    }
    const app = { getVersion: () => '0.6.4' }
    let exited = false
    try {
      vm.runInNewContext(main.slice(first, end), { process, app, commandLineAnswer })
    } catch (error) {
      if ((error as Error).message !== 'exited') throw error
      exited = true
    }
    return { process, exited }
  }

  it('answers and ends before it opens, locks or writes anything', () => {
    // Nothing but imports and the output's guard comes before it.
    const before = main.slice(main.lastIndexOf('\nimport ', first), first)
    expect(before.replace(/\/\/.*$/gm, '').match(/^\w.*\($|^\w.*\)$/gm)).toEqual([
      'surviveClosedOutput()',
    ])
    expect(end).toBeGreaterThan(first)
    const { process, exited } = start('--version')
    expect(process.stdout.write).toHaveBeenCalledExactlyOnceWith('0.6.4\n')
    expect(process.exit).toHaveBeenCalledExactlyOnceWith(0)
    expect(exited).toBe(true)
  })

  it('goes on with every other start', () => {
    const { process, exited } = start('--updated')
    expect(process.stdout.write).not.toHaveBeenCalled()
    expect(exited).toBe(false)
  })
})

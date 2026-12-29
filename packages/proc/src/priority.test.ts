import { spawnSync } from 'node:child_process'
import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { answerFirst } from './priority.js'

const { PRIORITY_ABOVE_NORMAL, PRIORITY_NORMAL } = os.constants.priority

describe('answerFirst', () => {
  it('puts a process one step above normal on Windows only', () => {
    const setPriority = vi.fn()
    answerFirst(0, 'darwin', setPriority)
    answerFirst(0, 'linux', setPriority)
    expect(setPriority).not.toHaveBeenCalled()
    answerFirst(4711, 'win32', setPriority)
    expect(setPriority).toHaveBeenCalledExactlyOnceWith(4711, PRIORITY_ABOVE_NORMAL)
  })

  it('goes on where the computer refuses', () => {
    expect(() =>
      answerFirst(0, 'win32', () => {
        throw new Error('EACCES')
      }),
    ).not.toThrow()
  })

  it.runIf(process.platform === 'win32')('leaves the programs it starts at normal', () => {
    const read = `process.stdout.write(String(os.getPriority()))`
    const script = `
      const os = require('node:os')
      os.setPriority(0, ${PRIORITY_ABOVE_NORMAL})
      const { spawnSync } = require('node:child_process')
      ${read}
      process.stdout.write(' ' + spawnSync(process.execPath, ['-e', "${read}"]).stdout)`
    const { stdout } = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(stdout).toBe(`${PRIORITY_ABOVE_NORMAL} ${PRIORITY_NORMAL}`)
  })
})

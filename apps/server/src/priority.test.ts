import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { answerFirst } from './priority.js'

const { PRIORITY_ABOVE_NORMAL, PRIORITY_NORMAL } = os.constants.priority

describe('answerFirst', () => {
  it('puts this process one step above normal on Windows only', () => {
    const setPriority = vi.fn()
    answerFirst('darwin', setPriority)
    answerFirst('linux', setPriority)
    expect(setPriority).not.toHaveBeenCalled()
    answerFirst('win32', setPriority)
    expect(setPriority).toHaveBeenCalledExactlyOnceWith(0, PRIORITY_ABOVE_NORMAL)
  })

  it('goes on where the computer refuses', () => {
    expect(() =>
      answerFirst('win32', () => {
        throw new Error('EACCES')
      }),
    ).not.toThrow()
  })

  it('comes before the rest of the server is read', () => {
    const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
    expect(/^import .*$/m.exec(main)?.[0]).toBe("import './main-first.js'")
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

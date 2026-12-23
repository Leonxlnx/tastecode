import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { surviveClosedOutput } from './output.js'

/** A program that logs three times, a moment apart, and says in a file how far it came. */
const program = (guard: string) => `
  const { appendFileSync } = require('node:fs')
  ${guard}
  const wait = () => new Promise((resolve) => setTimeout(resolve, 100))
  void (async () => {
    for (const n of [1, 2, 3]) {
      console.log('line ' + n)
      console.error('line ' + n)
      appendFileSync(process.argv[1], String(n))
      await wait()
    }
  })()
`

/** Runs it with nobody reading its output. */
async function unread(guard: string): Promise<{ code: number | null; reached: string }> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-output-'))
  const file = path.join(directory, 'reached')
  try {
    const child = spawn(process.execPath, ['-e', program(guard), file], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    child.stdout.destroy()
    child.stderr.destroy()
    const [code] = (await once(child, 'exit')) as [number | null]
    return { code, reached: readFileSync(file, 'utf8') }
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}

describe('a process whose output nobody reads any more', () => {
  // Seen on Windows, where the app is most often started by a program that goes away.
  it.runIf(process.platform === 'win32')('ends at a line it logs, without this', async () => {
    const { code, reached } = await unread('')
    expect(code).not.toBe(0)
    // It ran, and a logged line ended it.
    expect(reached).toMatch(/^1/)
  })

  it('goes on', async () => {
    expect(await unread(`;(${surviveClosedOutput.toString()})()`)).toEqual({
      code: 0,
      reached: '123',
    })
  })
})

describe('errors of the output', () => {
  const before = new Map(
    [process.stdout, process.stderr].map((one) => [one, one.listeners('error')]),
  )
  afterEach(() => {
    vi.restoreAllMocks()
    for (const [stream, listeners] of before)
      for (const listener of stream.listeners('error'))
        if (!listeners.includes(listener)) stream.off('error', listener as () => void)
  })

  it('count unless the other end is closed', () => {
    surviveClosedOutput()
    for (const stream of [process.stdout, process.stderr]) {
      for (const code of ['EPIPE', 'ERR_STREAM_DESTROYED'])
        expect(() => stream.emit('error', Object.assign(new Error(code), { code }))).not.toThrow()
      const full = Object.assign(new Error('no space left'), { code: 'ENOSPC' })
      expect(() => stream.emit('error', full)).toThrow(full)
      expect(() => stream.emit('error', new Error('no code'))).toThrow('no code')
    }
  })
})

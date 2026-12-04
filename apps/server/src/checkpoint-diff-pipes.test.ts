import childProcess, { type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnOwned } from '@harness/proc/kill'
import { gitOutputWithin } from './checkpoint.js'

vi.mock('@harness/proc/kill', { spy: true })

function runningGit() {
  const child = Object.assign(new EventEmitter(), {
    pid: undefined,
    exitCode: null as number | null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
  })
  // Replace only the native spawn. The read still uses its real process-ownership code.
  vi.spyOn(childProcess, 'spawn').mockReturnValueOnce(child as unknown as ChildProcess)
  syncBuiltinESMExports()
  return child
}

const exit = (child: ReturnType<typeof runningGit>, code: number) => {
  child.exitCode = code
  child.emit('exit', code, null)
}

const released = (child: ReturnType<typeof runningGit>) => {
  expect([child.stdin, child.stdout, child.stderr].map((pipe) => pipe.destroyed)).toEqual([
    true,
    true,
    true,
  ])
  expect(child.stdout.listenerCount('data')).toBe(0)
  expect(child.stderr.listenerCount('data')).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
}

afterEach(() => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  vi.useRealTimers()
})

it('settles and closes inherited pipes when an exited Git misses the deadline', async () => {
  vi.useFakeTimers()
  const child = runningGit()
  const read = gitOutputWithin(process.cwd(), ['diff'], 100, 25)
  child.stdout.write('diff --git a/file b/file\n')
  // A helper Git started still holds stdout: no close comes.
  exit(child, 0)
  await vi.advanceTimersByTimeAsync(25)
  expect(await read).toBeUndefined()
  released(child)
})

it('settles without waiting for close when the output outgrows the buffer limit', async () => {
  vi.useFakeTimers()
  const child = runningGit()
  const read = gitOutputWithin(process.cwd(), ['diff'], 100, 25, 8)
  child.stdout.write('0123456789')
  expect(await read).toBeUndefined()
  released(child)
})

it('settles without waiting for close after a pipe error', async () => {
  vi.useFakeTimers()
  const child = runningGit()
  const read = gitOutputWithin(process.cwd(), ['diff'], 100, 25)
  child.stderr.emit('error', new Error('pipe closed'))
  expect(await read).toBeUndefined()
  released(child)
})

it.each([1_000, 10])('reads trailing output after exit (limit %i)', async (limit) => {
  vi.useFakeTimers()
  const child = runningGit()
  const whole = 'diff --git a/file b/file\nü\nGIT binary patch\n\n'
  const bytes = Buffer.from(whole)
  const split = bytes.indexOf(0xc3) + 1
  const read = gitOutputWithin(process.cwd(), ['diff'], limit, 25)
  // Half of a two-byte character, then the rest after Git exited.
  child.stdout.write(bytes.subarray(0, split))
  exit(child, 0)
  child.stdout.end(bytes.subarray(split))
  child.stderr.end()
  child.stdin.end()
  child.emit('close', 0, null)
  expect(await read).toEqual(limit >= whole.length ? whole : { length: whole.length })
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps no more than the limit of a longer output while Git still writes', async () => {
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void
  const child = runningGit()
  const read = gitOutputWithin(process.cwd(), ['diff'], 1024 * 1024, 60_000)
  gc()
  const before = process.memoryUsage().heapUsed
  const chunk = Buffer.alloc(1024 * 1024, 'a')
  for (let index = 0; index < 96; index += 1) {
    child.stdout.write(chunk)
    await new Promise((resolve) => setImmediate(resolve))
  }
  gc()
  const held = process.memoryUsage().heapUsed - before
  exit(child, 0)
  child.stdout.end()
  child.stderr.end()
  child.emit('close', 0, null)

  expect(await read).toEqual({ length: 96 * 1024 * 1024 })
  // 96 MiB went through; keeping it to measure it afterwards would hold all of it.
  expect(held).toBeLessThan(16 * 1024 * 1024)
})

it('keeps the processes Git started until its output closes', async () => {
  const child = runningGit()
  const read = gitOutputWithin(process.cwd(), ['diff'], 100, 25)
  exit(child, 0)
  child.stdout.end()
  child.stderr.end()
  child.emit('close', 0, null)
  await read
  // Stopping the group when Git exits would cut off output a helper still writes.
  expect(spawnOwned).toHaveBeenCalledWith(
    'git',
    ['diff'],
    expect.objectContaining({ keepGroupAfterExit: true }),
  )
})

const FIRST_HUNK = 'diff --git a/one b/one\n'
const SECOND_HUNK = 'diff --git a/two b/two\nGIT binary patch\n\n'

describe.skipIf(process.platform === 'win32')('a Git whose helper writes after it exits', () => {
  const directories: string[] = []
  const savedPath = process.env.PATH
  afterEach(() => {
    process.env.PATH = savedPath
    delete process.env.HARNESS_TEST_HELPER_DELAY
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true })
  })

  /** A `git` on PATH that writes one hunk, leaves a helper in its group to write the next, and exits 0. */
  function gitWithHelper(delayMs: number) {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-git-helper-'))
    directories.push(directory)
    const helper = `setTimeout(() => process.stdout.write(${JSON.stringify(SECOND_HUNK)}), Number(process.env.HARNESS_TEST_HELPER_DELAY))`
    const git = path.join(directory, 'git')
    writeFileSync(
      git,
      [
        '#!/usr/bin/env node',
        "const { spawn } = require('node:child_process')",
        `spawn(process.execPath, ['-e', ${JSON.stringify(helper)}], { stdio: ['ignore', 'inherit', 'inherit'] }).unref()`,
        // Exits 0 once its own hunk is written; it does not wait for the helper.
        `process.stdout.write(${JSON.stringify(FIRST_HUNK)})`,
      ].join('\n'),
    )
    chmodSync(git, 0o755)
    process.env.PATH = [directory, path.dirname(process.execPath), savedPath].join(path.delimiter)
    process.env.HARNESS_TEST_HELPER_DELAY = String(delayMs)
  }

  it('reads what the helper writes after Git exited', async () => {
    const whole = FIRST_HUNK + SECOND_HUNK
    gitWithHelper(200)
    expect(await gitOutputWithin(process.cwd(), ['diff'], 1_000, 10_000)).toBe(whole)
    gitWithHelper(200)
    expect(await gitOutputWithin(process.cwd(), ['diff'], 10, 10_000)).toEqual({
      length: whole.length,
    })
  })

  it('fails when the helper still holds the output at the deadline', async () => {
    gitWithHelper(5_000)
    expect(await gitOutputWithin(process.cwd(), ['diff'], 1_000, 500)).toBeUndefined()
  })
})

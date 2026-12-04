import childProcess, { type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { PassThrough } from 'node:stream'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { gitOutputWithin } from './checkpoint.js'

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

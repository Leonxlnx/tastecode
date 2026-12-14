import childProcess, { type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { indexTrustsWorkingTree } from './checkpoint-index.js'

function exitedGit() {
  const child = Object.assign(new EventEmitter(), {
    exitCode: 0,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  })
  // Replace only the native spawn. The probe still uses its real process-ownership code.
  vi.spyOn(childProcess, 'spawn').mockReturnValueOnce(child as unknown as ChildProcess)
  syncBuiltinESMExports()
  return child
}

afterEach(() => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  vi.useRealTimers()
})

it('closes inherited pipes when an exited Git misses the probe deadline', async () => {
  vi.useFakeTimers()
  const child = exitedGit()
  const probe = indexTrustsWorkingTree(process.cwd(), 25)
  child.stdout.write('H tracked\0')
  child.emit('exit', 0, null)
  await vi.advanceTimersByTimeAsync(25)
  expect(await probe).toBe(false)
  expect([child.stdin, child.stdout, child.stderr].map((pipe) => pipe.destroyed)).toEqual([
    true,
    true,
    true,
  ])
  expect(child.stdout.listenerCount('data')).toBe(0)
  expect(child.stderr.listenerCount('data')).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('releases the deadline after an early pipe error without waiting for close', async () => {
  vi.useFakeTimers()
  const child = exitedGit()
  const probe = indexTrustsWorkingTree(process.cwd(), 25)
  child.stderr.emit('error', new Error('pipe closed'))
  expect(await probe).toBe(false)
  expect(child.stdout.destroyed).toBe(true)
  expect(child.stderr.destroyed).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  ['H ordinary\0', true],
  ['h hidden\0', false],
] as const)('drains trailing index flags after exit (%j)', async (tail, trusted) => {
  vi.useFakeTimers()
  const child = exitedGit()
  const probe = indexTrustsWorkingTree(process.cwd(), 25)
  child.stdout.write('H tracked\0')
  child.emit('exit', 0, null)
  child.stdout.end(tail)
  child.stderr.end()
  child.stdin.end()
  child.emit('close', 0, null)
  expect(await probe).toBe(trusted)
  expect(vi.getTimerCount()).toBe(0)
})

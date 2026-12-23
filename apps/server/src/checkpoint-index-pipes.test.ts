import childProcess, { type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { indexTrustsWorkingTree } from './checkpoint-index.js'

// Outside every repository, so the one git started is the probe's own.
const folder = mkdtempSync(path.join(os.tmpdir(), 'index-pipes-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))
const nextTurn = setImmediate

function exitedGit() {
  const child = Object.assign(new EventEmitter(), {
    exitCode: 0,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  })
  // Replace only the native spawn. The probe still uses its real process-ownership code.
  const started = new Promise<void>((resolve) => {
    vi.spyOn(childProcess, 'spawn').mockImplementationOnce(() => {
      // The probe listens to the child by the next turn of the event loop.
      nextTurn(resolve)
      return child as unknown as ChildProcess
    })
  })
  syncBuiltinESMExports()
  return { child, started }
}

afterEach(() => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  vi.useRealTimers()
})

it('closes inherited pipes when an exited Git misses the probe deadline', async () => {
  vi.useFakeTimers()
  const { child, started } = exitedGit()
  const probe = indexTrustsWorkingTree(folder, 25)
  await started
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
  const { child, started } = exitedGit()
  const probe = indexTrustsWorkingTree(folder, 25)
  await started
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
  const { child, started } = exitedGit()
  const probe = indexTrustsWorkingTree(folder, 25)
  await started
  child.stdout.write('H tracked\0')
  child.emit('exit', 0, null)
  child.stdout.end(tail)
  child.stderr.end()
  child.stdin.end()
  child.emit('close', 0, null)
  expect(await probe).toBe(trusted)
  expect(vi.getTimerCount()).toBe(0)
})

it('asks a second Git when the first hangs at its start', async () => {
  vi.useFakeTimers()
  const hung = exitedGit()
  const unref = vi.fn()
  Object.assign(hung.child, { exitCode: null, signalCode: null, unref })
  const second = exitedGit()
  const probe = indexTrustsWorkingTree(folder, 100)
  await hung.started
  await vi.advanceTimersByTimeAsync(50)
  expect(childProcess.spawn).toHaveBeenCalledTimes(2)
  await second.started
  second.child.stdout.end('H tracked\0')
  second.child.stderr.end()
  await vi.advanceTimersByTimeAsync(0)
  second.child.emit('close', 0, null)
  expect(await probe).toBe(true)
  // The first is not waited for; it goes when it ends or its time is up.
  expect(unref).toHaveBeenCalledOnce()
  hung.child.emit('exit', null, 'SIGTERM')
  expect(vi.getTimerCount()).toBe(0)
})

it('asks a second Git when the first never ran', async () => {
  vi.useFakeTimers()
  const lost = exitedGit()
  const second = exitedGit()
  const probe = indexTrustsWorkingTree(folder, 100)
  await lost.started
  // Windows had no room to start it.
  lost.child.emit('close', 0xc0000142, null)
  await vi.advanceTimersByTimeAsync(50)
  expect(childProcess.spawn).toHaveBeenCalledTimes(2)
  await second.started
  second.child.emit('close', 0, null)
  expect(await probe).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('gives the second Git the whole limit too, then stops both', async () => {
  vi.useFakeTimers()
  const first = exitedGit()
  const second = exitedGit()
  const probe = indexTrustsWorkingTree(folder, 100)
  await first.started
  await vi.advanceTimersByTimeAsync(50)
  await second.started
  await vi.advanceTimersByTimeAsync(99)
  expect(second.child.stdout.destroyed).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(await probe).toBe(false)
  expect([first, second].map(({ child }) => child.stdout.destroyed)).toEqual([true, true])
  expect(vi.getTimerCount()).toBe(0)
})

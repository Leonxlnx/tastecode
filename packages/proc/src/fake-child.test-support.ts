import { ChildProcess } from 'node:child_process'
import { PassThrough, type Writable } from 'node:stream'
import { vi } from 'vitest'

/** A child process no system knows: real streams and events, and it ends when a test says so. */
export function fakeChild(stdin: Writable = new PassThrough()) {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdio: [Writable, PassThrough, PassThrough, undefined, undefined] = [
    stdin,
    stdout,
    stderr,
    undefined,
    undefined,
  ]
  return Object.assign(new ChildProcess(), {
    stdin,
    stdout,
    stderr,
    stdio,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    pid: undefined,
    kill: vi.fn(() => true),
  })
}

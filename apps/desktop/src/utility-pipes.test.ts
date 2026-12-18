import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UtilityPipes } from './utility-pipes.js'

const LIMIT = 1_500

class FakePipe extends EventEmitter {
  destroyed = false
  destroyCalls = 0
  destroy(): void {
    this.destroyCalls++
    this.destroyed = true
    // A socket's 'close' comes after its handle closed, on a later turn of the loop.
    setImmediate(() => this.emit('close'))
  }
}

describe('UtilityPipes', () => {
  it('keeps each socket piped into a stream and closes it at closeAll', async () => {
    const pipes = new UtilityPipes()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    pipes.track(stdout)
    pipes.track(stderr)
    const a = new FakePipe()
    const b = new FakePipe()
    stdout.emit('pipe', a)
    stderr.emit('pipe', b)
    expect(pipes.size).toBe(2)

    let closed = false
    const done = pipes.closeAll(LIMIT).then(() => (closed = true))
    expect(a.destroyCalls).toBe(1)
    expect(b.destroyCalls).toBe(1)
    // Not settled before the sockets said they are closed.
    expect(closed).toBe(false)
    await done
    expect(closed).toBe(true)
    expect(pipes.size).toBe(0)
  })

  it('forgets a socket that closed by itself and settles at once with none open', async () => {
    const pipes = new UtilityPipes()
    const stdout = new PassThrough()
    pipes.track(stdout)
    const a = new FakePipe()
    stdout.emit('pipe', a)
    a.emit('close')
    expect(pipes.size).toBe(0)
    await pipes.closeAll(LIMIT)
    expect(a.destroyCalls).toBe(0)
  })

  it('waits for a socket that is already being destroyed without destroying it again', async () => {
    const pipes = new UtilityPipes()
    const stdout = new PassThrough()
    pipes.track(stdout)
    const a = new FakePipe()
    stdout.emit('pipe', a)
    a.destroyed = true
    const done = pipes.closeAll(LIMIT)
    expect(a.destroyCalls).toBe(0)
    a.emit('close')
    await done
  })

  it('takes a real socket piped by Readable.pipe', async () => {
    const pipes = new UtilityPipes()
    const target = new PassThrough()
    pipes.track(target)
    const source = new PassThrough()
    source.pipe(target)
    expect(pipes.size).toBe(1)
    await pipes.closeAll(LIMIT)
    expect(source.destroyed).toBe(true)
  })

  describe('the limit', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('settles after the limit when a pipe never says it closed', async () => {
      vi.useFakeTimers()
      const pipes = new UtilityPipes()
      const stdout = new PassThrough()
      pipes.track(stdout)
      const stuck = new FakePipe()
      stuck.destroy = () => {
        stuck.destroyCalls++
        stuck.destroyed = true
        // no 'close', ever
      }
      stdout.emit('pipe', stuck)
      let settled = false
      const done = pipes.closeAll(LIMIT).then(() => (settled = true))
      await vi.advanceTimersByTimeAsync(LIMIT - 1)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await done
      expect(settled).toBe(true)
      expect(stuck.destroyCalls).toBe(1)
    })

    it('does not wait for the limit when every pipe closes', async () => {
      vi.useFakeTimers()
      const pipes = new UtilityPipes()
      const stdout = new PassThrough()
      pipes.track(stdout)
      const a = new FakePipe()
      a.destroy = () => {
        a.destroyCalls++
        a.destroyed = true
        queueMicrotask(() => a.emit('close'))
      }
      stdout.emit('pipe', a)
      let settled = false
      const done = pipes.closeAll(LIMIT).then(() => (settled = true))
      await vi.advanceTimersByTimeAsync(0)
      await done
      expect(settled).toBe(true)
      // The limit's timer was cleared, not left to run.
      expect(vi.getTimerCount()).toBe(0)
    })

    it('settles when a destroy throws', async () => {
      const pipes = new UtilityPipes()
      const stdout = new PassThrough()
      pipes.track(stdout)
      const a = new FakePipe()
      a.destroy = () => {
        throw new Error('gone')
      }
      stdout.emit('pipe', a)
      await pipes.closeAll(LIMIT)
    })
  })

  it('ignores a missing stream', () => {
    const pipes = new UtilityPipes()
    pipes.track(null)
    pipes.track(undefined)
    expect(pipes.size).toBe(0)
  })
})

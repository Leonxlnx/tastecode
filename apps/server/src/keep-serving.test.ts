import { describe, expect, it, vi } from 'vitest'
import { keepServing, portError, SURVIVED_MESSAGE } from './keep-serving.js'

function serving() {
  let time = 0
  const end = vi.fn()
  const log = vi.fn<(line: string) => void>()
  const tell = vi.fn<(message: { type: string; text: string }) => void>()
  return {
    end,
    log,
    tell,
    pass: (ms: number) => (time += ms),
    ...keepServing({ end, log, tell, now: () => time }),
  }
}

describe('an error nobody handled in a serving server', () => {
  it('is written down with its code and told once, and the server goes on', () => {
    const server = serving()
    const gone = Object.assign(new Error('spawn some-agent ENOENT'), {
      code: 'ENOENT',
      syscall: 'spawn some-agent',
    })
    server.uncaught(gone)
    server.uncaught(gone)
    expect(server.end).not.toHaveBeenCalled()
    expect(server.log).toHaveBeenCalledTimes(2)
    expect(server.tell).toHaveBeenCalledOnce()
    const told = server.tell.mock.calls[0]![0]
    expect(told.type).toBe(SURVIVED_MESSAGE)
    expect(told.text).toContain("code: 'ENOENT'")
    expect(told.text).toContain("syscall: 'spawn'")
  })

  it('ends the server once when they keep coming, and not when they are far apart', () => {
    const server = serving()
    for (let n = 0; n < 40; n += 1) {
      server.uncaught(new Error('one now and then'))
      server.pass(10_000)
    }
    expect(server.end).not.toHaveBeenCalled()
    for (let n = 0; n < 30; n += 1) server.uncaught(new Error('a flood'))
    expect(server.end).toHaveBeenCalledOnce()
  })

  it('never ends it over promises nobody waited for', () => {
    const server = serving()
    for (let n = 0; n < 200; n += 1) server.rejected(new Error(`probe ${n} failed`))
    expect(server.end).not.toHaveBeenCalled()
    // Bounded: the crash log is small.
    expect(server.tell.mock.calls.length).toBeLessThanOrEqual(20)
  })

  it('outlives a value that is no error, a long one, and a channel that is closed', () => {
    const server = serving()
    server.tell.mockImplementation(() => {
      throw new Error('channel closed')
    })
    expect(() => server.uncaught(undefined)).not.toThrow()
    expect(() => server.uncaught(new Error('x'.repeat(100_000)))).not.toThrow()
    expect(server.tell.mock.calls.every(([message]) => message.text.length <= 4_000)).toBe(true)
  })
})

describe('an error of the port', () => {
  it('says which port is taken when the server cannot start, as the desktop reads it', () => {
    const taken = Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' })
    expect(portError(taken, 4311, false)).toMatch(/^\[server\] port 4311 is already in use/)
    expect(portError(new Error('listen EACCES'), 4311, false)).toBe('[server] listen EACCES')
  })

  it('is one lost connection once the server listens', () => {
    const full = Object.assign(new Error('accept ENOBUFS'), { code: 'ENOBUFS' })
    expect(portError(full, 4311, true)).toBe(
      '[server] a connection could not be accepted: accept ENOBUFS',
    )
  })
})

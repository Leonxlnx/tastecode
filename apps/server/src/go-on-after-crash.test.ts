import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AFTER_CRASH_VARIABLE, GoOnAfterCrash, takeAfterCrash } from './go-on-after-crash.js'

beforeEach(() => vi.useFakeTimers({ now: 1_000_000_000 }))
afterEach(() => vi.useRealTimers())

const HOUR = 60 * 60_000

/** The store, which outlives each server, and what each server's chats did. */
function app() {
  let saved: string | undefined
  const went: string[] = []
  const log: string[] = []
  const held = new Map<string, string>()
  const start = vi.fn(async (threadId: string) => void went.push(threadId))
  const prepare = vi.fn(async (_threadId: string) => {})
  /** A server starts: after a crash with the chats it cut off, or after a quit. */
  const server = (cut: string[] | undefined) => {
    const goOn = new GoOnAfterCrash({
      read: () => saved,
      write: (value) => (saved = value),
      holds: (threadId) => held.get(threadId),
      prepare,
      start,
      log: (line) => log.push(line),
    })
    goOn.started(cut)
    goOn.begin()
    return goOn
  }
  return { server, went, log, held, start, prepare, saved: () => saved }
}

it('reads the desktop’s mark once and leaves it to no program the server starts', () => {
  const env = { [AFTER_CRASH_VARIABLE]: '1', PATH: 'kept' }
  expect(takeAfterCrash(env)).toBe(true)
  expect(env).toEqual({ PATH: 'kept' })
  expect(takeAfterCrash(env)).toBe(false)
  expect(takeAfterCrash({ [AFTER_CRASH_VARIABLE]: 'yes' })).toBe(false)
})

it('waits a moment, then goes on with one chat after the other', async () => {
  const { server, went, start } = app()
  server(['a', 'b'])
  await vi.advanceTimersByTimeAsync(14_900)
  expect(start).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(200)
  expect(went).toEqual(['a'])
  await vi.advanceTimersByTimeAsync(2_500)
  expect(went).toEqual(['a'])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(went).toEqual(['a', 'b'])
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(went).toEqual(['a', 'b'])
})

it('does nothing after a quit, also not with what a crash before it had left waiting', async () => {
  const { server, went } = app()
  server(['a']).close()
  server(undefined)
  await vi.advanceTimersByTimeAsync(60_000)
  // Nor does a crash that has nothing to do with that chat bring it back.
  server([])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(went).toEqual([])
})

it('goes on twice an hour at most, whatever ends the server, and again after that hour', async () => {
  const { server, went, log } = app()
  for (let crash = 0; crash < 4; crash += 1) {
    const goOn = server(['a'])
    await vi.advanceTimersByTimeAsync(60_000)
    goOn.close()
  }
  expect(went).toEqual(['a', 'a'])
  expect(log.at(-1)).toContain('a stays as it is: it went on by itself too often lately')
  await vi.advanceTimersByTimeAsync(HOUR)
  server(['a'])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(went).toEqual(['a', 'a', 'a'])
})

it('counts a start before it is made, and tries again what a second crash caught before its turn', async () => {
  const { server, start } = app()
  // Each server goes down while the chat's agent still starts.
  start.mockImplementation(() => new Promise(() => {}))
  for (let crash = 0; crash < 4; crash += 1) {
    // Only the first crash cut the chat off; the others found it resting.
    const goOn = server(crash === 0 ? ['a'] : [])
    await vi.advanceTimersByTimeAsync(16_000)
    goOn.close()
  }
  expect(start).toHaveBeenCalledTimes(2)
})

it('counts a read before it is made: one that ends the server is not tried for ever', async () => {
  const { server, start, prepare, log } = app()
  prepare.mockImplementation(() => new Promise(() => {}))
  for (let crash = 0; crash < 5; crash += 1) {
    server(crash === 0 ? ['a'] : [])
    // The server ends in the middle of the read, without a word.
    await vi.advanceTimersByTimeAsync(16_000)
  }
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(start).not.toHaveBeenCalled()
  expect(log.at(-1)).toContain('a stays as it is: it went on by itself too often lately')
})

it('takes the count back when the chat does not start after its read', async () => {
  const { server, held, prepare, start, saved } = app()
  const during: Array<() => void> = []
  prepare.mockImplementation(async () => during.shift()!())
  const goOn = server(['a', 'b'])
  during.push(
    () => void held.set('a', 'the person was faster'),
    () => goOn.overtaken('b'),
  )
  await vi.advanceTimersByTimeAsync(60_000)
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(start).not.toHaveBeenCalled()
  expect(JSON.parse(saved()!)).toEqual({ waiting: [], starts: {} })
})

it('leaves a chat alone that was written to first, or that is held', async () => {
  const { server, went, held, log } = app()
  held.set('b', 'its account is at its limit')
  const goOn = server(['a', 'b', 'c', 'd'])
  goOn.overtaken('a')
  await vi.advanceTimersByTimeAsync(16_000)
  expect(went).toEqual(['c'])
  expect(log).toContain('[after a restart] b stays as it is: its account is at its limit')
  goOn.forget()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(went).toEqual(['c'])
})

it('goes on with the next chat when one fails or takes too long, and never tries it again', async () => {
  const { server, went, start, log } = app()
  start.mockRejectedValueOnce(new Error('no agent'))
  start.mockImplementationOnce(() => new Promise(() => {}))
  server(['a', 'b', 'c'])
  await vi.advanceTimersByTimeAsync(20_000)
  expect(start.mock.calls).toEqual([['a'], ['b']])
  expect(log[0]).toBe('[after a restart] a did not go on: no agent')
  await vi.advanceTimersByTimeAsync(40_000)
  expect(went).toEqual(['c'])
  expect(start).toHaveBeenCalledTimes(3)
})

it('keeps the gap between two chats when both waited for the same long read', async () => {
  const { server, went, prepare, log } = app()
  let read!: () => void
  const reading = new Promise<void>((resolve) => (read = resolve))
  prepare.mockImplementation(() => reading)
  const goOn = server(['a', 'b', 'c', 'd'])
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  expect(went).toEqual([])
  goOn.overtaken('b')
  read()
  await vi.advanceTimersByTimeAsync(100)
  expect(went).toEqual(['a'])
  prepare.mockRejectedValueOnce(new Error('it runs in Grok'))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(went).toEqual(['a', 'd'])
  expect(log).toContain('[after a restart] c stays as it is: it runs in Grok')
})

it('starts nothing it cannot count, and gets over a damaged record', async () => {
  const start = vi.fn(async () => {})
  const log = vi.fn()
  const goOn = new GoOnAfterCrash({
    read: () => 'no JSON',
    write: () => {
      throw new Error('disk is full')
    },
    holds: () => undefined,
    prepare: async () => {},
    start,
    log,
  })
  goOn.started(['a'])
  goOn.begin()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(start).not.toHaveBeenCalled()
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining('disk is full'))
})

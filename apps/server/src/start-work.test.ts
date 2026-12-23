import { afterEach, describe, expect, it, vi } from 'vitest'
import { Pace, STEP_MS } from './clean-up-steps.js'
import { LoopGuard } from './loop-guard.js'
import { StartWork } from './start-work.js'

const works: StartWork[] = []

function setup() {
  const log: string[] = []
  const failures: string[] = []
  let quiet = Promise.resolve()
  const work = new StartWork({
    quiet: () => quiet,
    failed: (name, error) => failures.push(`${name}: ${String(error)}`),
    guard: new LoopGuard((line) => log.push(line)),
    pauseMs: 1,
  })
  works.push(work)
  return { work, log, failures, holdUntil: (next: Promise<void>) => (quiet = next) }
}

/** Holds the thread, as one long statement would. */
function hold(ms: number) {
  for (const until = performance.now() + ms; performance.now() < until;);
}

afterEach(async () => {
  await Promise.all(works.splice(0).map((work) => work.close()))
})

describe('what a start leaves for later', () => {
  it('runs one job after the other, once, and goes on after one that failed', async () => {
    const { work, failures } = setup()
    const steps: string[] = []
    work.add('first', async (pause) => {
      steps.push('first begins')
      await pause()
      await pause()
      steps.push('first ends')
    })
    work.add('broken', () => {
      throw new Error('disk full')
    })
    work.add('last', () => steps.push('last'))
    expect(steps).toEqual([])
    work.start()
    work.start()
    await vi.waitFor(() => expect(steps).toEqual(['first begins', 'first ends', 'last']))
    expect(failures).toEqual(['broken: Error: disk full'])
  })

  it('waits while an answer streams, also between two steps', async () => {
    const { work, holdUntil } = setup()
    let steps = 0
    let streamed: () => void = () => {}
    work.add('clean-up', async (pause) => {
      steps += 1
      holdUntil(new Promise((resolve) => (streamed = resolve)))
      await pause()
      steps += 1
    })
    work.start()
    await vi.waitFor(() => expect(steps).toBe(1))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(steps).toBe(1)
    streamed()
    await vi.waitFor(() => expect(steps).toBe(2))
  })

  it('ends at the next pause when the app closes, and starts nothing more', async () => {
    const { work, failures, holdUntil } = setup()
    const ended = vi.fn()
    const next = vi.fn()
    work.add('clean-up', async (pause) => {
      holdUntil(new Promise(() => {}))
      try {
        for (;;) await pause()
      } finally {
        ended()
      }
    })
    work.add('next', next)
    work.start()
    await vi.waitFor(() => expect(ended).not.toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 30))
    await work.close()
    expect(ended).toHaveBeenCalledTimes(1)
    expect(next).not.toHaveBeenCalled()
    expect(failures).toEqual([])
  })
})

describe('naming the work that held the server', () => {
  it('names what ran while nothing was answered, and how long', async () => {
    const { work, log } = setup()
    work.add('reading saved chats', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      hold(400)
    })
    let done = false
    work.add('short steps', async (pause) => {
      for (let step = 0; step < 5; step += 1) {
        hold(STEP_MS)
        await pause()
      }
      done = true
    })
    work.start()
    await vi.waitFor(() => expect(done).toBe(true), 10_000)
    const held = log.filter((line) => line.includes('reading saved chats'))
    expect(held).toHaveLength(1)
    expect(held[0]).toMatch(/^\[server\] no answers for \d+ ms \(\d+ ms of work\) while: reading/)
    expect(Number(/for (\d+) ms/.exec(held[0]!)?.[1])).toBeGreaterThanOrEqual(300)
  })

  it('keeps no timer once nothing runs in the background', async () => {
    vi.useFakeTimers()
    try {
      const guard = new LoopGuard(() => {})
      let finish: () => void = () => {}
      const one = guard.watch('one', () => new Promise<void>((resolve) => (finish = resolve)))
      const two = guard.watch('two', () => Promise.reject(new Error('no')))
      await expect(two).rejects.toThrow('no')
      expect(vi.getTimerCount()).toBe(1)
      finish()
      await one
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

it('takes more rows at once while they are small, and fewer as soon as they are not', () => {
  const pace = new Pace(100)
  expect(pace.rows).toBe(1)
  for (let statement = 0; statement < 10; statement += 1) pace.took(0.1)
  expect(pace.rows).toBe(100)
  pace.took(STEP_MS / 3)
  expect(pace.rows).toBe(100)
  for (let statement = 0; statement < 10; statement += 1) pace.took(STEP_MS)
  expect(pace.rows).toBe(1)
})

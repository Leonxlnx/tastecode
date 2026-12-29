import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { patience } from './patience.js'

/** Keeps this process from doing anything else, as a full processor or a sleep does. */
function standStill(ms: number): void {
  const until = performance.now() + ms
  while (performance.now() < until);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('patience', () => {
  it('gives up after its limit, once', async () => {
    const giveUp = vi.fn()
    const started = performance.now()
    await new Promise<void>((resolve) => {
      patience(40, () => {
        giveUp()
        resolve()
      })
    })
    expect(performance.now() - started).toBeGreaterThanOrEqual(38)
    await wait(80)
    expect(giveUp).toHaveBeenCalledOnce()
  })

  it('says nothing once it has ended', async () => {
    const giveUp = vi.fn()
    patience(20, giveUp).end()
    await wait(60)
    expect(giveUp).not.toHaveBeenCalled()
  })

  it('starts over when refreshed', () => {
    vi.useFakeTimers()
    try {
      const giveUp = vi.fn()
      const limit = patience(3_000, giveUp)
      vi.advanceTimersByTime(2_900)
      limit.refresh()
      vi.advanceTimersByTime(2_900)
      expect(giveUp).not.toHaveBeenCalled()
      vi.advanceTimersByTime(200)
      expect(giveUp).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not count the time this process stood still', async () => {
    const giveUp = vi.fn()
    const limit = patience(2_000, giveUp)
    const started = performance.now()
    standStill(2_300)
    // A plain timer of 2 s has run out by now.
    await wait(200)
    expect(giveUp).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(giveUp).toHaveBeenCalled(), { timeout: 5_000 })
    expect(performance.now() - started).toBeGreaterThanOrEqual(3_200)
    limit.end()
  })

  it('reads an answer that came while this process stood still', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'harness-patience-'))
    const said = path.join(folder, 'said')
    const script = `process.stdout.write('here', () => require('fs').writeFileSync(${JSON.stringify(said)}, ''))`
    const child = spawn(process.execPath, ['-e', script], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    const ended = once(child, 'close')
    const seen: string[] = []
    const limit = patience(300, () => seen.push('gave up'))
    child.stdout.once('data', (text) => {
      seen.push(String(text))
      limit.end()
    })
    while (!existsSync(said)) standStill(400)
    await ended
    rmSync(folder, { recursive: true, force: true })
    expect(seen).toEqual(['here'])
  })
})

import { describe, expect, it, vi } from 'vitest'
import { FLOOD_PER_SECOND, FLOOD_SECONDS, RequestFlood, stopFloodingPage } from './browser-flood.js'

/** `perSecond` requests of page 7 in each of `seconds` seconds, spread over each second. */
function send(flood: RequestFlood, clock: { t: number }, perSecond: number, seconds: number) {
  for (let s = 0; s < seconds; s++) {
    const start = clock.t
    for (let i = 0; i < perSecond; i++) {
      clock.t = start + Math.floor((i * 1000) / perSecond)
      flood.count(7)
    }
    clock.t = start + 1000
  }
}

describe('RequestFlood', () => {
  const setup = () => {
    const clock = { t: 1_000_000 }
    const stop = vi.fn()
    return { clock, stop, flood: new RequestFlood(stop, () => clock.t) }
  }

  it('stops a page that stays above the limit for the whole stretch', () => {
    const { clock, stop, flood } = setup()
    send(flood, clock, 600, FLOOD_SECONDS + 1)
    flood.count(7)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith(7)
  })

  it('leaves a page alone that bursts at load and then calms down', () => {
    const { clock, stop, flood } = setup()
    send(flood, clock, 1500, 2)
    send(flood, clock, 20, 10)
    expect(stop).not.toHaveBeenCalled()
  })

  it('leaves a page alone that stays just under the limit', () => {
    const { clock, stop, flood } = setup()
    send(flood, clock, FLOOD_PER_SECOND, 20)
    expect(stop).not.toHaveBeenCalled()
  })

  it('starts counting again after a quiet second', () => {
    const { clock, stop, flood } = setup()
    send(flood, clock, 600, FLOOD_SECONDS - 1)
    clock.t += 3000
    send(flood, clock, 600, FLOOD_SECONDS - 1)
    expect(stop).not.toHaveBeenCalled()
  })

  it('counts each page on its own and ignores requests of no page', () => {
    const { clock, stop, flood } = setup()
    for (let s = 0; s <= FLOOD_SECONDS; s++) {
      for (let i = 0; i < 200; i++) {
        flood.count(7)
        flood.count(8)
        flood.count(undefined)
      }
      clock.t += 1000
    }
    flood.count(7)
    expect(stop).not.toHaveBeenCalled()
  })
})

describe('stopFloodingPage', () => {
  const page = (over: Record<string, unknown> = {}) => ({
    id: 12,
    getType: () => 'webview',
    isDestroyed: () => false,
    hostWebContents: { isDestroyed: () => false, send: vi.fn() },
    forcefullyCrashRenderer: vi.fn(),
    ...over,
  })

  it('tells the window first, then ends the page', () => {
    const flooding = page()
    expect(stopFloodingPage(flooding)).toBe(true)
    expect(flooding.hostWebContents.send).toHaveBeenCalledWith('harness:browserPageState', {
      guestId: 12,
      state: 'flooded',
    })
    expect(flooding.forcefullyCrashRenderer).toHaveBeenCalledTimes(1)
    expect(flooding.hostWebContents.send.mock.invocationCallOrder[0]).toBeLessThan(
      flooding.forcefullyCrashRenderer.mock.invocationCallOrder[0]!,
    )
  })

  it('leaves alone anything that is no Browser page, and a page that is gone', () => {
    for (const other of [page({ getType: () => 'window' }), page({ isDestroyed: () => true })]) {
      expect(stopFloodingPage(other)).toBe(false)
      expect(other.forcefullyCrashRenderer).not.toHaveBeenCalled()
    }
    expect(stopFloodingPage(undefined)).toBe(false)
  })
})

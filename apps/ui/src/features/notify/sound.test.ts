// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** A sound context that only writes down what it is told. */
function context(now = 0) {
  const tones: { hz: number; start: number; stop: number; peak: number }[] = []
  let peak = 0
  return {
    tones,
    currentTime: now,
    destination: {},
    close: vi.fn(async () => {}),
    createOscillator() {
      const tone = { hz: 0, start: 0, stop: 0, peak: 0 }
      tones.push(tone)
      return {
        type: '',
        frequency: {
          set value(hz: number) {
            tone.hz = hz
          },
        },
        connect: (next: unknown) => {
          tone.peak = peak
          return next
        },
        start: (at: number) => (tone.start = at),
        stop: (at: number) => (tone.stop = at),
      }
    },
    createGain: () => ({
      gain: {
        setValueAtTime: (value: number) => expect(value).toBe(0),
        linearRampToValueAtTime: (value: number) => (peak = value),
        exponentialRampToValueAtTime: (value: number) => expect(value).toBeLessThan(0.001),
      },
      connect: () => {},
    }),
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  localStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the setting', () => {
  it('is on until switched off, stays so, and follows a second window', async () => {
    const { notifySound, setNotifySound } = await import('./sound')
    expect(notifySound()).toBe(true)
    setNotifySound(false)
    expect(notifySound()).toBe(false)
    vi.resetModules()
    expect((await import('./sound')).notifySound()).toBe(false)
    setNotifySound(true)
    expect(notifySound()).toBe(true)
  })
})

describe('the two notes of a Linux window', () => {
  it('are soft, short and end by themselves', async () => {
    const { drawSound } = await import('./sound')
    const drawn = context(5)
    const end = drawSound(drawn as unknown as BaseAudioContext)
    expect(drawn.tones).toHaveLength(2)
    expect(end - 5).toBeLessThan(0.8)
    expect(drawn.tones.reduce((sum, tone) => sum + tone.peak, 0)).toBeLessThan(0.15)
    for (const tone of drawn.tones) {
      expect(tone.start).toBeGreaterThanOrEqual(5)
      expect(tone.stop).toBeLessThanOrEqual(end)
    }
  })

  it('are not played over themselves, and play again after', async () => {
    const made: ReturnType<typeof context>[] = []
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        const one = context()
        made.push(one)
        return one
      }),
    )
    const { playSound } = await import('./sound')
    playSound()
    playSound()
    expect(made).toHaveLength(1)
    vi.advanceTimersByTime(2000)
    expect(made[0]!.close).toHaveBeenCalledOnce()
    playSound()
    expect(made).toHaveLength(2)
  })

  it('are nothing where the window can make no sound', async () => {
    const { playSound } = await import('./sound')
    vi.stubGlobal('AudioContext', undefined)
    expect(() => playSound()).not.toThrow()
  })
})

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = 'yolren.backdrop'

/** A fresh copy of the module, so what it read from localStorage at first use starts over. */
async function load() {
  vi.resetModules()
  return import('./config')
}

beforeEach(() => {
  localStorage.clear()
})

describe('the backdrop config', () => {
  it('is off by default, so the interface looks as it did and draws nothing', async () => {
    const { backdrop, DEFAULT_BACKDROP } = await load()
    expect(DEFAULT_BACKDROP.source).toBe('off')
    expect(backdrop()).toEqual(DEFAULT_BACKDROP)
  })

  it('makes a complete, valid config out of anything', async () => {
    const { normalizeBackdrop, DEFAULT_BACKDROP } = await load()
    expect(normalizeBackdrop(null)).toEqual(DEFAULT_BACKDROP)
    expect(normalizeBackdrop('streaks')).toEqual(DEFAULT_BACKDROP)
    const odd = normalizeBackdrop({
      source: 'image',
      pattern: 'bloom',
      style: 'ascii',
      amount: 140.6,
      focus: { x: -1, y: '0.33333' },
      reach: '50',
      detail: Number.NaN,
      speed: -3,
      angle: 200,
      colour: 'agent',
      hue: 359.6,
      saturation: 12.4,
      react: 'yes',
      sessionAmount: 30,
    })
    expect(odd).toEqual({
      ...DEFAULT_BACKDROP,
      // Sable's image source and Agent colour do not exist here: back to the default.
      source: 'off',
      colour: 'ember',
      pattern: 'streaks',
      style: 'ascii',
      amount: 100,
      focus: { x: 0, y: 0.333 },
      reach: 50,
      speed: 0,
      angle: 180,
      hue: 360,
      saturation: 12,
    })
    // Keys it does not know are dropped.
    expect(odd).not.toHaveProperty('sessionAmount')
  })

  it('has Sable’s eight presets, each on and each already valid', async () => {
    const { BACKDROP_PRESETS, normalizeBackdrop, presetOf } = await load()
    expect(BACKDROP_PRESETS.map((one) => one.name)).toEqual([
      'Quiet',
      'Streaks',
      'Corner',
      'ASCII',
      'Halftone',
      'Still',
      'Mono',
      'Vivid',
    ])
    for (const one of BACKDROP_PRESETS) {
      expect(one.config.source).toBe('pattern')
      expect(normalizeBackdrop(one.config)).toEqual(one.config)
      expect(presetOf(one.config)?.id).toBe(one.id)
    }
  })

  it('keeps a change, tells whoever listens, and reads it back next time', async () => {
    const first = await load()
    const heard = vi.fn()
    const quiet = first.BACKDROP_PRESETS[0]!.config
    const stop = first.onBackdrop(heard)
    first.setBackdrop(quiet)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(first.backdrop()).toEqual(quiet)
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual(quiet)
    // The same value again is no change.
    first.setBackdrop({ amount: quiet.amount })
    expect(heard).toHaveBeenCalledTimes(1)
    stop()

    const again = await load()
    expect(again.backdrop()).toEqual(quiet)
  })

  it('follows a change made in another window', async () => {
    const config = await load()
    const heard = vi.fn()
    const stop = config.onBackdrop(heard)
    localStorage.setItem(KEY, JSON.stringify({ source: 'pattern', amount: 30 }))
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    expect(heard).toHaveBeenCalled()
    expect(config.backdrop()).toMatchObject({ source: 'pattern', amount: 30 })
    stop()
  })

  it('falls back to the default when what is kept cannot be read', async () => {
    localStorage.setItem(KEY, '{not json')
    const { backdrop, DEFAULT_BACKDROP } = await load()
    expect(backdrop()).toEqual(DEFAULT_BACKDROP)
  })

  it('turns detail into a cell size from 14 px (coarse) to 3 px (fine)', async () => {
    const { backdropCell } = await load()
    expect(backdropCell(0)).toBe(14)
    expect(backdropCell(100)).toBe(3)
    expect(backdropCell(94)).toBe(4)
  })
})

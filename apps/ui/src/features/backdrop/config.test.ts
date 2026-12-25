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
  it('is a picture of the app’s by default, with Quiet’s animation parts, for someone who never set it', async () => {
    const { backdrop, presetOf, DEFAULT_BACKDROP } = await load()
    expect(DEFAULT_BACKDROP).toMatchObject({ source: 'scene', scene: 'clouds', look: 'logo' })
    expect(presetOf({ ...DEFAULT_BACKDROP, source: 'pattern' })?.id).toBe('quiet')
    expect(backdrop()).toEqual(DEFAULT_BACKDROP)
  })

  /** The whole config as versions before the pictures kept it. */
  const FIRST = {
    source: 'gradient',
    look: 'logo',
    effect: 'none',
    effectAmount: 60,
    still: false,
    behindChats: false,
    pattern: 'streaks',
    style: 'dither',
    amount: 4,
    focus: { x: 0.62, y: 1 },
    reach: 60,
    detail: 94,
    speed: 20,
    angle: 35,
    colour: 'ember',
    hue: 28,
    saturation: 70,
    react: true,
  }

  it('gives whoever still had the first default today’s, and keeps their switches', async () => {
    localStorage.setItem(KEY, JSON.stringify(FIRST))
    const first = await load()
    expect(first.backdrop()).toEqual(first.DEFAULT_BACKDROP)
    localStorage.setItem(KEY, JSON.stringify({ ...FIRST, still: true, behindChats: true }))
    const second = await load()
    expect(second.backdrop()).toEqual({
      ...second.DEFAULT_BACKDROP,
      still: true,
      behindChats: true,
    })
  })

  it('shows the app’s picture once to whoever had a gradient or an animation, one press from theirs', async () => {
    for (const changed of [
      { look: 'horizon' },
      { effect: 'dither' },
      { source: 'pattern', pattern: 'tiles', amount: 40, colour: 'forest' },
    ] as const) {
      localStorage.setItem(KEY, JSON.stringify({ ...FIRST, ...changed }))
      const first = await load()
      expect(first.backdrop()).toEqual({ ...FIRST, ...changed, source: 'scene', scene: 'clouds' })
      const own = 'source' in changed ? changed.source : 'gradient'
      first.setBackdrop({ source: own })
      expect((await load()).backdrop()).toMatchObject({ ...FIRST, ...changed, source: own })
    }
  })

  it('leaves a picture of one’s own, and no background, as they are', async () => {
    for (const changed of [
      { source: 'picture' },
      { source: 'off' },
      // An animation of no strength was how it was switched off.
      { source: 'pattern', amount: 0 },
    ]) {
      localStorage.setItem(KEY, JSON.stringify({ ...FIRST, ...changed }))
      const { backdrop } = await load()
      expect(backdrop()).toMatchObject({ ...FIRST, ...changed })
    }
  })

  it('keeps the gradient for whoever chooses it now, with everything else at the default', async () => {
    const first = await load()
    first.setBackdrop({ source: 'gradient' })
    const second = await load()
    expect(second.backdrop()).toEqual({ ...second.DEFAULT_BACKDROP, source: 'gradient' })
  })

  it('keeps a chosen picture, and shows the default for one that does not exist', async () => {
    const first = await load()
    first.setBackdrop({ source: 'scene', scene: 'dunes' })
    expect((await load()).backdrop()).toMatchObject({ source: 'scene', scene: 'dunes' })
    localStorage.setItem(KEY, JSON.stringify({ version: 2, source: 'scene', scene: 'ocean' }))
    expect((await load()).backdrop()).toMatchObject({ source: 'scene', scene: 'clouds' })
  })

  it('reads damaged and foreign values without breaking', async () => {
    for (const kept of [
      '',
      'null',
      '[]',
      '7',
      '"scene"',
      '{',
      '{"focus":null,"source":["scene"]}',
    ]) {
      localStorage.setItem(KEY, kept)
      const { backdrop, DEFAULT_BACKDROP } = await load()
      expect(backdrop()).toEqual(DEFAULT_BACKDROP)
    }
  })

  it('keeps a background that was switched off off, and any other kept look as it was', async () => {
    localStorage.setItem(KEY, JSON.stringify({ source: 'off', amount: 8, reach: 72, speed: 30 }))
    const first = await load()
    expect(first.backdrop()).toMatchObject({ source: 'off', amount: 8, reach: 72, speed: 30 })
    localStorage.setItem(
      KEY,
      JSON.stringify({ version: 2, source: 'pattern', pattern: 'tiles', amount: 40 }),
    )
    const second = await load()
    expect(second.backdrop()).toMatchObject({ source: 'pattern', pattern: 'tiles', amount: 40 })
    // What was not kept comes from the default.
    expect(second.backdrop().speed).toBe(second.DEFAULT_BACKDROP.speed)
  })

  it('makes the presets from Sable’s own default look, not from the default here', async () => {
    const { BACKDROP_PRESETS } = await load()
    const by = (id: string) => BACKDROP_PRESETS.find((one) => one.id === id)!.config
    expect(by('ascii')).toMatchObject({ speed: 30, focus: { x: 0.72, y: 0.78 }, reach: 100 })
    expect(by('halftone')).toMatchObject({ speed: 30, amount: 44 })
    expect(by('mono')).toMatchObject({ speed: 30, detail: 94 })
    expect(by('quiet')).toMatchObject({ amount: 4, reach: 60, speed: 20, focus: { x: 0.62, y: 1 } })
  })

  it('makes a complete, valid config out of anything', async () => {
    const { normalizeBackdrop, DEFAULT_BACKDROP } = await load()
    expect(normalizeBackdrop(null)).toEqual(DEFAULT_BACKDROP)
    expect(normalizeBackdrop('streaks')).toEqual(DEFAULT_BACKDROP)
    const odd = normalizeBackdrop({
      source: 'image',
      look: 'sunset',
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
      source: 'scene',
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
    const quiet = first.BACKDROP_PRESETS[7]!.config
    const stop = first.onBackdrop(heard)
    first.setBackdrop(quiet)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(first.backdrop()).toEqual(quiet)
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({ version: 2, ...quiet })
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
    localStorage.setItem(KEY, JSON.stringify({ version: 2, source: 'pattern', amount: 30 }))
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

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  LUNERI_HEAD_HEIGHT,
  LUNERI_MIN_SIZE,
  luneriBackground,
  luneriInitialState,
  luneriTitleBarOptions,
  parseLuneriGrounds,
  restoredBounds,
  setLuneriGrounds,
  sideChatBounds,
  trafficLightsY,
} from './luneri-window.js'
import { DEFAULT_ZOOM_FACTOR } from './zoom-shortcuts.js'

const workArea = { x: 0, y: 25, width: 1920, height: 1015 }

describe('the ground a window opens in', () => {
  it('is the app’s own, or the theme’s in the looks it has', () => {
    expect([luneriBackground(true), luneriBackground(false)]).toEqual(['#090909', '#f3f4f6'])
    expect(setLuneriGrounds({ dark: '#0e0f17' })).toBe(true)
    expect(setLuneriGrounds({ dark: '#0e0f17' })).toBe(false)
    expect([luneriBackground(true), luneriBackground(false)]).toEqual(['#0e0f17', '#f3f4f6'])
    expect(setLuneriGrounds({})).toBe(true)
    expect(luneriBackground(true)).toBe('#090909')
  })

  it('reads a kept file with anything wrong in it as no colour', () => {
    expect(parseLuneriGrounds({ dark: '#0e0f1', light: 7 })).toEqual({})
    expect(parseLuneriGrounds(null)).toBeUndefined()
  })
})

describe('trafficLightsY', () => {
  it('puts the 14-point lights on the middle line of the zoomed 44 px row', () => {
    expect(trafficLightsY(1)).toBe(15)
    // The page opens at 110 %: the row is 48.4 points tall, its middle line at 24.2.
    expect(trafficLightsY(1.1)).toBe(17)
    expect(trafficLightsY(1.5)).toBe(26)
    expect(trafficLightsY(0.67)).toBe(8)
    expect(trafficLightsY(0.25)).toBe(0)
  })

  it('treats a zoom it cannot use as 100 %', () => {
    expect(trafficLightsY(Number.NaN)).toBe(15)
    expect(trafficLightsY(0)).toBe(15)
  })
})

describe('luneriTitleBarOptions', () => {
  it('opens the macOS traffic lights on the top row at the default zoom', () => {
    expect(luneriTitleBarOptions('darwin')).toEqual({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: trafficLightsY(DEFAULT_ZOOM_FACTOR) },
    })
    expect(luneriTitleBarOptions('darwin', 14).trafficLightPosition).toEqual({ x: 14, y: 17 })
  })

  it('uses the same top row height as the page', () => {
    const css = readFileSync(
      fileURLToPath(new URL('../../ui/src/styles/desktop.css', import.meta.url)),
      'utf8',
    )
    expect(css).toMatch(new RegExp(`--nd-head-h: ${LUNERI_HEAD_HEIGHT}px;`))
  })

  it('has no native caption buttons or overlay on Windows and Linux', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const options = luneriTitleBarOptions(platform)
      expect(options).toEqual({ titleBarStyle: 'hidden' })
      expect(options).not.toHaveProperty('titleBarOverlay')
    }
  })
})

describe('restoredBounds', () => {
  it('is most of the work area, centred in it', () => {
    expect(restoredBounds(workArea)).toEqual({ x: 192, y: 101, width: 1536, height: 863 })
  })

  it('never goes under the minimum size or over the work area', () => {
    const small = { x: 10, y: 10, width: 540, height: 460 }
    const bounds = restoredBounds(small)
    expect(bounds.width).toBe(540)
    expect(bounds.height).toBe(460)
    const medium = { x: 0, y: 0, width: 600, height: 500 }
    expect(restoredBounds(medium).width).toBe(LUNERI_MIN_SIZE.width)
    expect(restoredBounds(medium).height).toBe(LUNERI_MIN_SIZE.height)
  })
})

describe('the smallest window', () => {
  it('fits where Windows snaps one: half of a small laptop, a third of a full HD screen', () => {
    // The work area is the screen less its taskbar.
    for (const [width, height] of [
      [1366 / 2, 768 - 48],
      [1536 / 2, 864 - 48],
      [1920 / 3, 1080 - 48],
      [1920 / 2, (1080 - 48) / 2],
    ] as const) {
      expect(LUNERI_MIN_SIZE.width).toBeLessThanOrEqual(width)
      expect(LUNERI_MIN_SIZE.height).toBeLessThanOrEqual(height)
    }
  })
})

describe('luneriInitialState', () => {
  it('fills the work area on a first macOS launch', () => {
    expect(luneriInitialState('darwin', undefined, workArea, undefined)).toEqual({
      bounds: workArea,
      fullScreen: false,
      maximized: false,
    })
  })

  it('opens maximised on a first Windows or Linux launch', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const state = luneriInitialState(platform, undefined, workArea, undefined)
      expect(state.maximized).toBe(true)
      expect(state.bounds).toEqual(restoredBounds(workArea))
    }
  })

  it('restores a saved window, clamped to the interface minimum size', () => {
    const saved = {
      version: 1 as const,
      bounds: { x: 100, y: 100, width: 500, height: 400 },
      fullScreen: false,
      maximized: false,
    }
    const state = luneriInitialState('win32', saved, workArea, workArea)
    expect(state.maximized).toBe(false)
    expect(state.bounds).toMatchObject({ x: 100, y: 100, ...LUNERI_MIN_SIZE })
    expect(
      luneriInitialState('darwin', { ...saved, fullScreen: true }, workArea, workArea).fullScreen,
    ).toBe(true)
  })
})

describe('sideChatBounds', () => {
  it('sits by the right edge of the window it came from', () => {
    const from = { x: 100, y: 100, width: 1200, height: 800 }
    expect(sideChatBounds(from, workArea)).toEqual({ x: 876, y: 164, width: 400, height: 620 })
  })

  it('stays inside the work area', () => {
    expect(sideChatBounds(undefined, workArea)).toMatchObject({ x: 0, y: 89 })
  })
})

import { describe, expect, it, vi } from 'vitest'
import { createWindowGlass, type GlassWindow, type WindowGlassHost } from './window-glass.js'

const GROUND = '#090909'
const CLEAR = '#00000000'
const MAC = { platform: 'darwin', systemVersion: '15.1.0' }
const WINDOWS = { platform: 'win32', systemVersion: '10.0.26200' }

/** A window that remembers what was asked of it, in order. As Electron's, `none` turns it white. */
function fakeWindow() {
  const asked: string[] = []
  let colour = ''
  const window: GlassWindow = {
    isDestroyed: () => false,
    setBackgroundColor: (next) => {
      asked.push(`colour ${next}`)
      colour = next
    },
    setBackgroundMaterial: (material) => {
      asked.push(`material ${material}`)
      colour = material === 'none' ? '#FFFFFFFF' : CLEAR
    },
    setVibrancy: (type) => void asked.push(`vibrancy ${type}`),
  }
  return { window, asked, colour: () => colour }
}

function setup(system: Pick<WindowGlassHost, 'platform' | 'systemVersion'>, kept: unknown) {
  const fake = fakeWindow()
  let plain = false
  const save = vi.fn()
  const tell = vi.fn()
  const ground = vi.fn(() => GROUND)
  const glass = createWindowGlass({
    ...system,
    plainOnly: () => plain,
    ground,
    window: () => fake.window,
    load: () => kept,
    save,
    tell,
  })
  return { ...fake, glass, save, tell, ground, plainOnly: (now: boolean) => (plain = now) }
}

describe('the main window as glass', () => {
  it('is plain until somebody takes it, whatever the file holds', () => {
    for (const kept of [undefined, false, null, 'true', 1, {}]) {
      const { glass } = setup(WINDOWS, kept)
      expect(glass.state()).toEqual({ on: false, can: 'yes' })
      expect(glass.options()).toEqual({ backgroundColor: GROUND })
    }
  })

  it('opens as it was the last time, clear from the start', () => {
    expect(setup(WINDOWS, true).glass.options()).toEqual({
      backgroundMaterial: 'acrylic',
      backgroundColor: CLEAR,
    })
    const mac = setup(MAC, true)
    expect(mac.glass.options()).toEqual({
      vibrancy: 'under-window',
      visualEffectState: 'active',
      backgroundColor: CLEAR,
    })
    mac.glass.made(mac.window)
    expect(mac.asked).toEqual([])
  })

  it.each([WINDOWS, MAC])(
    'puts the kept look in place before it is made, glass or not',
    (system) => {
      for (const kept of [true, false]) {
        const { glass, ground } = setup(system, kept)
        glass.options()
        expect(ground).toHaveBeenCalled()
      }
    },
  )

  it('makes a plain window on a Mac so that it can become glass, and shows nothing of that', () => {
    const { glass, window, asked } = setup(MAC, false)
    expect(glass.options()).toEqual({
      vibrancy: 'under-window',
      visualEffectState: 'active',
      backgroundColor: GROUND,
    })
    glass.made(window)
    expect(asked).toEqual(['vibrancy null'])
  })

  it('changes the window while the app runs and keeps the choice, once', () => {
    const { glass, asked, save, colour } = setup(WINDOWS, false)
    glass.options()
    expect(glass.set(true)).toEqual({ on: true, can: 'yes' })
    glass.set(true)
    expect(asked).toEqual(['material acrylic', `colour ${CLEAR}`])
    expect(glass.colour()).toBe(CLEAR)
    glass.set(false)
    // Without a colour of its own after it the window would be white.
    expect(colour()).toBe(GROUND)
    expect(glass.colour()).toBe(GROUND)
    expect(save.mock.calls).toEqual([[true], [false]])
  })

  it('never has a Mac’s window clear with nothing behind it', () => {
    const { glass, asked } = setup(MAC, false)
    glass.options()
    glass.set(true)
    glass.set(false)
    expect(asked).toEqual([
      'vibrancy under-window',
      `colour ${CLEAR}`,
      `colour ${GROUND}`,
      'vibrancy null',
    ])
  })

  it.each([
    ['Windows 10', 'win32', '10.0.19045'],
    ['Linux', 'linux', '6.8.0'],
  ])('leaves the window alone on %s and says that there is none', (_, platform, systemVersion) => {
    const { glass, asked } = setup({ platform, systemVersion }, true)
    expect(glass.options()).toEqual({ backgroundColor: GROUND })
    expect(glass.set(true)).toEqual({ on: true, can: 'no' })
    glass.systemChanged()
    expect(asked).toEqual([])
    expect(glass.colour()).toBe(GROUND)
  })

  it('goes plain when the system’s transparency is switched off, tells the page, and comes back', () => {
    const { glass, asked, tell, save, plainOnly } = setup(WINDOWS, true)
    glass.options()
    glass.state()
    glass.systemChanged()
    expect(tell).not.toHaveBeenCalled()
    plainOnly(true)
    glass.systemChanged()
    expect(asked).toEqual(['material none', `colour ${GROUND}`])
    expect(tell).toHaveBeenLastCalledWith({ on: true, can: 'off' })
    plainOnly(false)
    glass.systemChanged()
    expect(glass.colour()).toBe(CLEAR)
    expect(tell).toHaveBeenLastCalledWith({ on: true, can: 'yes' })
    // What the person chose was never touched.
    expect(save).not.toHaveBeenCalled()
  })

  it('opens plain where transparency is switched off, though it was chosen', () => {
    const { glass, plainOnly } = setup(WINDOWS, true)
    plainOnly(true)
    expect(glass.options()).toEqual({ backgroundColor: GROUND })
  })
})

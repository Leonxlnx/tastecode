// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { panelKeyRows, windowChords, windowKeyGroups, type Chord } from './appKeys'
import { windowKeysFromPages, type WindowKey } from './features/browser/shell'

const MAC = navigator.userAgent.includes('Mac')

/** Whether a press of the window is one of `chords`, as the desktop shell decides it. */
function taken(chords: Chord[], press: Partial<WindowKey> & { key: string }) {
  const e = { code: '', control: false, meta: false, alt: false, shift: false, ...press }
  return chords.some((chord) => {
    const held = chord.mod === 'control' || !MAC ? e.control && !e.meta : e.meta && !e.control
    return (
      held &&
      e.shift === (chord.shift === true) &&
      e.alt === (chord.alt === true) &&
      (chord.key === e.key.toLowerCase() || (chord.code !== undefined && chord.code === e.code))
    )
  })
}

describe('the window-wide keys', () => {
  it('give every row Settings › Keyboard shortcuts shows its presses', () => {
    const rows = [...windowKeyGroups().flatMap((group) => group.rows), ...panelKeyRows()]
    expect(rows.length).toBeGreaterThan(15)
    for (const row of rows) expect(row.chords.length, row.label).toBeGreaterThan(0)
  })

  it('take from a Browser page only the keys a browser keeps from its pages', () => {
    const chords = windowChords()
    const primary = MAC ? { meta: true } : { control: true }
    expect(taken(chords, { key: 'Tab', control: true })).toBe(true)
    expect(taken(chords, { key: 'Tab', control: true, shift: true })).toBe(true)
    for (let n = 1; n <= 9; n++)
      expect(taken(chords, { key: String(n), code: `Digit${n}`, ...primary })).toBe(true)
    for (const key of ['w', 't', 'n', ','])
      expect(taken(chords, { key, ...primary }), key).toBe(true)
  })

  it("leave a page's own keys alone", () => {
    const chords = windowChords()
    const primary = MAC ? { meta: true } : { control: true }
    // An editor's bold and italic, a site's command palette, and every other letter.
    for (const key of ['k', 'b', 'i', 'j', '/', 'c', 'v', 'x', 'a', 'z', 'y', 'r', 'l'])
      expect(taken(chords, { key, ...primary }), key).toBe(false)
    expect(taken(chords, { key: 'k' })).toBe(false)
    for (const key of ['t', 'd', 'f', 'm', 'h', 'b'])
      expect(taken(chords, { key, shift: true, ...primary }), key).toBe(false)
    expect(taken(chords, { key: 'b', alt: true, ...primary })).toBe(false)
  })
})

describe('window keys pressed inside a Browser page', () => {
  afterEach(() => {
    delete (globalThis as { harness?: unknown }).harness
  })

  it('tell the shell the keys and press each one again in the window', () => {
    let heard: ((key: WindowKey) => void) | undefined
    const stop = vi.fn()
    const setWindowKeys = vi.fn()
    ;(globalThis as { harness?: unknown }).harness = {
      setWindowKeys,
      onWindowKey: (listener: (key: WindowKey) => void) => {
        heard = listener
        return stop
      },
    }
    const pressed: KeyboardEvent[] = []
    const onKey = (e: KeyboardEvent) => pressed.push(e)
    document.addEventListener('keydown', onKey)
    const chords = windowChords()
    const end = windowKeysFromPages(chords)
    expect(setWindowKeys).toHaveBeenCalledWith(chords)
    heard!({
      key: 'Tab',
      code: 'Tab',
      control: true,
      meta: false,
      alt: false,
      shift: true,
      repeat: false,
    })
    expect(pressed).toHaveLength(1)
    expect(pressed[0]).toMatchObject({
      key: 'Tab',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    })
    end()
    expect(stop).toHaveBeenCalledOnce()
    document.removeEventListener('keydown', onKey)
  })

  it('do nothing outside the desktop app', () => {
    expect(() => windowKeysFromPages(windowChords())()).not.toThrow()
  })
})

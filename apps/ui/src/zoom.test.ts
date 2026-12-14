// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ZOOM, startZoom, zoomBy, zoomReset } from './zoom'

describe('zoomBy', () => {
  afterEach(() => {
    delete (window as { yolren?: unknown }).yolren
    localStorage.clear()
  })

  it('steps from the zoom the window shows, not the one it last set', () => {
    // The desktop shell opens a window with nothing kept at 110 %.
    let shown = 1.1
    const set = vi.fn((factor: number) => (shown = factor))
    ;(window as { yolren?: unknown }).yolren = { zoom: { get: () => shown, set } }

    zoomBy(1)
    expect(set).toHaveBeenLastCalledWith(1.25)
    expect(localStorage.getItem('yolren.zoom')).toBe('1.25')
    zoomBy(-1)
    expect(set).toHaveBeenLastCalledWith(1.1)
  })

  it('keeps 100 % chosen with Ctrl+0 over a restart, like any level', () => {
    let shown = 1.25
    const set = vi.fn((factor: number) => (shown = factor))
    ;(window as { yolren?: unknown }).yolren = { zoom: { get: () => shown, set } }

    zoomReset()
    expect(set).toHaveBeenLastCalledWith(1)
    expect(localStorage.getItem('yolren.zoom')).toBe('1')
    // The next start puts it back.
    shown = 1
    set.mockClear()
    startZoom()
    expect(set).toHaveBeenCalledExactlyOnceWith(1)
  })

  it('opens at the default 110 % while nothing is kept, and at the kept level otherwise', () => {
    const set = vi.fn()
    ;(window as { yolren?: unknown }).yolren = { zoom: { get: () => 1, set } }
    startZoom()
    expect(set).toHaveBeenLastCalledWith(DEFAULT_ZOOM)
    expect(DEFAULT_ZOOM).toBe(1.1)
    localStorage.setItem('yolren.zoom', '1.5')
    startZoom()
    expect(set).toHaveBeenLastCalledWith(1.5)
    localStorage.setItem('yolren.zoom', 'nonsense')
    startZoom()
    expect(set).toHaveBeenLastCalledWith(DEFAULT_ZOOM)
  })
})

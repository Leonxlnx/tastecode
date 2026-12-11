// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { zoomBy } from './zoom'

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
})

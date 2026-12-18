// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyPng, copyText } from './clipboard'

type Shell = {
  harness?: {
    writeClipboardText?: (text: string) => Promise<void>
    writeClipboardImage?: (png: ArrayBuffer) => Promise<void>
  }
}

afterEach(() => {
  delete (window as Window & Shell).harness
  vi.unstubAllGlobals()
})

describe('copyText', () => {
  it('writes through the desktop shell when it has the bridge, not the refused browser clipboard', async () => {
    const bridge = vi.fn().mockResolvedValue(undefined)
    const browser = vi.fn().mockRejectedValue(new Error('Write permission denied'))
    ;(window as Window & Shell).harness = { writeClipboardText: bridge }
    vi.stubGlobal('navigator', { clipboard: { writeText: browser } })
    await expect(copyText('git switch main')).resolves.toBeUndefined()
    expect(bridge).toHaveBeenCalledExactlyOnceWith('git switch main')
    expect(browser).not.toHaveBeenCalled()
  })

  it('rejects when the shell refused, so nothing says Copied', async () => {
    ;(window as Window & Shell).harness = {
      writeClipboardText: vi.fn().mockRejectedValue(new Error('refused')),
    }
    await expect(copyText('x')).rejects.toThrow('refused')
  })

  it('uses the browser clipboard when there is no shell', async () => {
    const browser = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText: browser } })
    await copyText('plain tab')
    expect(browser).toHaveBeenCalledExactlyOnceWith('plain tab')
  })

  it('rejects when there is no clipboard at all', async () => {
    vi.stubGlobal('navigator', {})
    await expect(copyText('x')).rejects.toThrow('No clipboard')
  })
})

describe('copyPng', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])

  it('writes a Simulator screenshot through the desktop shell, not the refused browser clipboard', async () => {
    const bridge = vi.fn().mockResolvedValue(undefined)
    const browser = vi.fn().mockRejectedValue(new Error('Write permission denied'))
    ;(window as Window & Shell).harness = { writeClipboardImage: bridge }
    vi.stubGlobal('navigator', { clipboard: { write: browser } })
    // The bytes arrive as a view into a larger buffer; the shell takes an ArrayBuffer of them.
    const view = new Uint8Array([1, 2, ...png, 3]).subarray(2, 2 + png.length)
    await expect(copyPng(view)).resolves.toBeUndefined()
    expect(bridge).toHaveBeenCalledOnce()
    expect(bridge.mock.calls[0]?.[0]).toBeInstanceOf(ArrayBuffer)
    expect([...new Uint8Array(bridge.mock.calls[0]?.[0])]).toEqual([...png])
    expect(browser).not.toHaveBeenCalled()
  })

  it('uses the browser clipboard when there is no shell', async () => {
    const browser = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { write: browser } })
    await copyPng(png)
    expect(browser).toHaveBeenCalledOnce()
  })

  it('rejects when there is no clipboard at all, so nothing says copied', async () => {
    vi.stubGlobal('navigator', {})
    await expect(copyPng(png)).rejects.toThrow('No clipboard')
  })
})

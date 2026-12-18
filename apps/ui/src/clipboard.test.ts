// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText } from './clipboard'

type Shell = { harness?: { writeClipboardText?: (text: string) => Promise<void> } }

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

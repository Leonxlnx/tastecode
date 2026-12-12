import { describe, expect, it, vi } from 'vitest'
import {
  closeMainWindow,
  COMPUTER_USE_STOP_KEY,
  ComputerUseOverlay,
  overlayBounds,
  overlayPage,
  type ComputerUseOverlayDeps,
  type OverlayWindow,
} from './computer-use-overlay.js'

function setup(options: { keyTaken?: boolean } = {}) {
  const windows: Array<OverlayWindow & { shown: boolean; destroyed: boolean; page: string }> = []
  const keys = new Map<string, () => void>()
  const deps: ComputerUseOverlayDeps = {
    words: 'The app is using your computer · Ctrl+Alt+Esc stops it',
    wordsWithoutKey: 'The app is using your computer',
    log: vi.fn(),
    workArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
    createWindow: (_bounds, page) => {
      const window = {
        shown: false,
        destroyed: false,
        page,
        showInactive: vi.fn(() => void (window.shown = true)),
        hide: vi.fn(() => void (window.shown = false)),
        destroy: vi.fn(() => void (window.destroyed = true)),
        isDestroyed: () => window.destroyed,
        setBounds: vi.fn(),
      }
      windows.push(window)
      return window
    },
    registerKey: vi.fn((accelerator: string, onPress: () => void) => {
      if (options.keyTaken) return false
      keys.set(accelerator, onPress)
      return true
    }),
    unregisterKey: vi.fn((accelerator: string) => void keys.delete(accelerator)),
    onStop: vi.fn(),
  }
  return { overlay: new ComputerUseOverlay(deps), deps, windows, keys }
}

describe('computer-use overlay', () => {
  it('sits at the top centre of the main display', () => {
    expect(overlayBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({
      x: 780,
      y: 8,
      width: 360,
      height: 34,
    })
    // A main display that is not at the origin, under a top taskbar.
    expect(overlayBounds({ x: -1280, y: 40, width: 1280, height: 984 })).toMatchObject({
      x: -820,
      y: 48,
    })
  })

  it('shows while an agent uses the computer, and the key stops it from anywhere', () => {
    const { overlay, deps, windows, keys } = setup()
    overlay.update(true)
    expect(windows).toHaveLength(1)
    expect(windows[0]!.shown).toBe(true)
    expect(deps.registerKey).toHaveBeenCalledWith(COMPUTER_USE_STOP_KEY, expect.any(Function))
    keys.get(COMPUTER_USE_STOP_KEY)!()
    expect(deps.onStop).toHaveBeenCalledOnce()

    overlay.update(false)
    expect(windows[0]!.shown).toBe(false)
    // The key goes back to other apps when no agent uses the computer.
    expect(keys.has(COMPUTER_USE_STOP_KEY)).toBe(false)

    // The same window comes back; a repeated word changes nothing.
    overlay.update(true)
    overlay.update(true)
    expect(windows).toHaveLength(1)
    expect(windows[0]!.showInactive).toHaveBeenCalledTimes(2)
    expect(deps.registerKey).toHaveBeenCalledTimes(2)
  })

  it('still shows when another app holds the key, and gives back nothing it did not get', () => {
    const { overlay, deps, windows } = setup({ keyTaken: true })
    overlay.update(true)
    expect(windows[0]!.shown).toBe(true)
    overlay.update(false)
    expect(deps.unregisterKey).not.toHaveBeenCalled()
  })

  it('does not name a key it could not get, and says so in the log', () => {
    const options = { keyTaken: true }
    const { overlay, deps, windows } = setup(options)
    const words = (page: string) =>
      decodeURIComponent(page.replace(/^data:text\/html;charset=utf-8,/, ''))
    overlay.update(true)
    expect(words(windows[0]!.page)).toContain('The app is using your computer</div>')
    expect(words(windows[0]!.page)).not.toContain('Ctrl+Alt+Esc')
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(COMPUTER_USE_STOP_KEY))
    overlay.update(false)
    // Next time the key is free: the pill names it again.
    options.keyTaken = false
    overlay.update(true)
    expect(windows[0]!.destroyed).toBe(true)
    expect(windows).toHaveLength(2)
    expect(words(windows[1]!.page)).toContain('Ctrl+Alt+Esc stops it')
    expect(windows[1]!.shown).toBe(true)
  })

  it('says whether the pill is up, which is what the server waits for', () => {
    const { overlay, windows } = setup()
    expect(overlay.update(true)).toBe(true)
    expect(overlay.update(true)).toBe(true)
    expect(overlay.update(false)).toBe(false)
    // The pill window was closed under it (it should not be): the next notice opens a new one.
    expect(overlay.update(true)).toBe(true)
    windows[0]!.destroy()
    expect(overlay.update(true)).toBe(true)
    expect(windows).toHaveLength(2)
  })

  it('a key another app holds is no reason to refuse: the pill is up without naming it', () => {
    const { overlay } = setup({ keyTaken: true })
    expect(overlay.update(true)).toBe(true)
  })

  it('answers no when the pill cannot be shown, and says why in the log', () => {
    const { overlay, deps } = setup()
    deps.createWindow = () => {
      throw new Error('no display')
    }
    expect(overlay.update(true)).toBe(false)
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('no display'))
  })

  it('is gone for good on dispose', () => {
    const { overlay, windows, keys } = setup()
    overlay.update(true)
    overlay.dispose()
    expect(windows[0]!.destroyed).toBe(true)
    expect(keys.size).toBe(0)
    expect(overlay.shown).toBe(false)
  })

  describe("the main window's close button", () => {
    const parts = () => ({
      event: { preventDefault: vi.fn() },
      window: { hide: vi.fn() },
      stop: vi.fn(),
    })

    it('where it only hides the window (Windows), stops computer use as Stop does', () => {
      const { event, window, stop } = parts()
      closeMainWindow(true, event, window, stop)
      expect(stop).toHaveBeenCalledOnce()
      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(window.hide).toHaveBeenCalledOnce()
    })

    it('where it closes the window, stops it too and lets the window close', () => {
      const { event, window, stop } = parts()
      closeMainWindow(false, event, window, stop)
      expect(stop).toHaveBeenCalledOnce()
      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(window.hide).not.toHaveBeenCalled()
    })
  })

  it('is a page with its words only: no script, nothing loaded, the words escaped', () => {
    const page = decodeURIComponent(
      overlayPage('<b>Agent</b> & co').replace(/^data:text\/html;charset=utf-8,/, ''),
    )
    expect(page).toContain("default-src 'none'")
    expect(page).not.toMatch(/<script|src=|href=/i)
    expect(page).toContain('&#60;b&#62;Agent&#60;/b&#62; &#38; co')
  })
})

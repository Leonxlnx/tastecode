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
    shieldWindows: vi.fn((shielded: boolean) => void (shield.now = shielded)),
  }
  const shield = { now: false }
  return { overlay: new ComputerUseOverlay(deps), deps, windows, keys, shield }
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

  it('without the stop key there is no way to stop it: no pill, the answer is no', () => {
    // The pill takes no click, so its only Stop is the key. Another app holds it: the server
    // must not act, so nothing claims an agent may use the computer.
    const { overlay, deps, windows } = setup({ keyTaken: true })
    expect(overlay.update(true)).toBe(false)
    expect(windows.filter((window) => window.shown)).toEqual([])
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining(COMPUTER_USE_STOP_KEY))
    // Gives back nothing it did not get.
    expect(overlay.update(false)).toBe(false)
    expect(deps.unregisterKey).not.toHaveBeenCalled()
  })

  it('tries the key again on the next notice, and shows the pill with it once it is free', () => {
    const options = { keyTaken: true }
    const { overlay, windows, keys } = setup(options)
    const words = (page: string) =>
      decodeURIComponent(page.replace(/^data:text\/html;charset=utf-8,/, ''))
    expect(overlay.update(true)).toBe(false)
    overlay.update(false)
    options.keyTaken = false
    expect(overlay.update(true)).toBe(true)
    expect(keys.has(COMPUTER_USE_STOP_KEY)).toBe(true)
    const shown = windows.filter((window) => window.shown)
    expect(shown).toHaveLength(1)
    expect(words(shown[0]!.page)).toContain('Ctrl+Alt+Esc stops it')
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

  it('answers no when the pill cannot be shown, and says why in the log', () => {
    const { overlay, deps } = setup()
    deps.createWindow = () => {
      throw new Error('no display')
    }
    expect(overlay.update(true)).toBe(false)
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('no display'))
  })

  it("leaves the app's own windows out of captures while the pill is up, and only then", () => {
    const { overlay, deps, windows, shield } = setup()
    deps.createWindow = (bounds, page) => {
      // The agent may take a screenshot as soon as the pill is up: the windows are hidden first.
      expect(shield.now).toBe(true)
      return setup().deps.createWindow(bounds, page)
    }
    expect(overlay.update(true)).toBe(true)
    expect(shield.now).toBe(true)
    expect(overlay.update(false)).toBe(false)
    expect(shield.now).toBe(false)
    overlay.update(true)
    overlay.dispose()
    expect(shield.now).toBe(false)
    expect(windows).toHaveLength(0)
  })

  it('shields nothing without the stop key, and puts the windows back when the pill fails', () => {
    const taken = setup({ keyTaken: true })
    expect(taken.overlay.update(true)).toBe(false)
    expect(taken.deps.shieldWindows).not.toHaveBeenCalledWith(true)

    const broken = setup()
    broken.deps.createWindow = () => {
      throw new Error('no display')
    }
    expect(broken.overlay.update(true)).toBe(false)
    expect(broken.shield.now).toBe(false)
  })

  it('still shows the pill when the windows cannot be shielded, and says why', () => {
    const { overlay, deps } = setup()
    deps.shieldWindows = () => {
      throw new Error('window gone')
    }
    expect(overlay.update(true)).toBe(true)
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('window gone'))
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

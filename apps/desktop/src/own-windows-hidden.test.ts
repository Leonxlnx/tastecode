import { describe, expect, it, vi } from 'vitest'
import { canHideWindows, OwnWindowsHidden } from './own-windows-hidden.js'

const windowOf = () => {
  const window = {
    hidden: false,
    destroyed: false,
    isDestroyed: () => window.destroyed,
    setContentProtection: vi.fn((enable: boolean) => void (window.hidden = enable)),
  }
  return window
}

describe("the app's own windows while an agent uses the computer", () => {
  it('are left out of captures, also one that opens meanwhile, and come back after', () => {
    const main = windowOf()
    const chat = windowOf()
    const windows = [main]
    const own = new OwnWindowsHidden(() => windows)
    // Nothing is hidden while no agent uses the computer.
    own.update()
    expect(main.setContentProtection).not.toHaveBeenCalled()

    own.set(true)
    expect(main.hidden).toBe(true)
    windows.push(chat)
    own.update()
    expect(chat.hidden).toBe(true)
    expect(main.setContentProtection).toHaveBeenCalledOnce()

    // One that closed is left alone.
    chat.destroyed = true
    own.set(false)
    expect(main.hidden).toBe(false)
    expect(chat.setContentProtection).toHaveBeenCalledOnce()
    own.update()
    expect(main.hidden).toBe(false)
  })

  it('needs a Windows that can leave a window out: an older one would draw it black', () => {
    expect(canHideWindows('win32', '10.0.26100')).toBe(true)
    expect(canHideWindows('win32', '10.0.19041')).toBe(true)
    expect(canHideWindows('win32', '10.0.18363')).toBe(false)
    expect(canHideWindows('darwin', '15.1.0')).toBe(false)
  })
})

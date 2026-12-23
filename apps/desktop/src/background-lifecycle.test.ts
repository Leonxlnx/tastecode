import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  configureWindowClose,
  shouldHideWindowOnClose,
  type ClosableWindow,
} from './background-lifecycle.js'

function mainWindow(platform: NodeJS.Platform, options: { ending?: boolean; full?: boolean } = {}) {
  const window = Object.assign(new EventEmitter(), {
    hide: vi.fn(),
    isFullScreen: () => options.full === true,
    setFullScreen: vi.fn(),
  })
  const closePopups = vi.fn()
  const closeSideChat = vi.fn()
  const stopComputerUse = vi.fn()
  configureWindowClose(window as unknown as ClosableWindow, {
    platform,
    isEnding: () => options.ending === true,
    closePopups,
    closeSideChat,
    stopComputerUse,
  })
  const event = { preventDefault: vi.fn() }
  return { window, event, closePopups, closeSideChat, stopComputerUse }
}

describe('desktop background lifecycle', () => {
  it('keeps the window and its page alive behind the close button, and never blocks a quit', () => {
    expect(shouldHideWindowOnClose(false)).toBe(true)
    expect(shouldHideWindowOnClose(true)).toBe(false)
  })

  it.each(['win32', 'darwin', 'linux'] as const)(
    'on %s the close button hides the window with its pop-ups and side chat',
    (platform) => {
      const { window, event, closePopups, closeSideChat, stopComputerUse } = mainWindow(platform)
      window.emit('close', event)
      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(window.hide).toHaveBeenCalledOnce()
      expect(closePopups).toHaveBeenCalledOnce()
      expect(closeSideChat).toHaveBeenCalledOnce()
      expect(stopComputerUse).toHaveBeenCalledOnce()
    },
  )

  it('lets the window close once the app quits or installs an update', () => {
    const { window, event, closeSideChat } = mainWindow('darwin', { ending: true })
    window.emit('close', event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(window.hide).not.toHaveBeenCalled()
    expect(closeSideChat).toHaveBeenCalledOnce()
  })

  it('leaves full screen on macOS before it hides, so no black Space stays', () => {
    const { window, event } = mainWindow('darwin', { full: true })
    window.emit('close', event)
    expect(window.setFullScreen).toHaveBeenCalledExactlyOnceWith(false)
    expect(window.hide).not.toHaveBeenCalled()
    window.emit('leave-full-screen')
    expect(window.hide).toHaveBeenCalledOnce()
  })

  it('keeps the side chat while the main window is only covered, minimized or healed', () => {
    const { window, closeSideChat } = mainWindow('darwin')
    // What macOS emits for a covered window, and the visibility watchdog's hide and show.
    window.emit('hide')
    window.emit('show')
    expect(closeSideChat).not.toHaveBeenCalled()
    window.emit('closed')
    expect(closeSideChat).toHaveBeenCalledOnce()
  })
})

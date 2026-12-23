import { closeMainWindow } from './computer-use-overlay.js'

/**
 * Whether the main window's close button only hides it. On macOS too: its page sends the
 * notifications, the Dock badge and the count that keeps the computer awake, so agents that go on
 * working after the red button would do so unseen. Not once the app ends: a quit, or an update on
 * macOS, waits until every window is closed.
 */
export function shouldHideWindowOnClose(appIsEnding: boolean): boolean {
  return !appIsEnding
}

/** The parts of the main window its close button uses, so it can be tested without Electron. */
export type ClosableWindow = {
  hide(): void
  isFullScreen(): boolean
  setFullScreen(on: boolean): void
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): unknown
  on(event: 'closed', listener: () => void): unknown
  once(event: 'leave-full-screen', listener: () => void): unknown
}

/**
 * The main window's close button: the window hides (or closes, once the app ends) and takes its
 * pop-ups and the popped-out side chat with it. Never on 'hide': macOS says that also when the
 * window is only covered, minimized or on another Space, and the visibility watchdog hides and
 * shows it on Windows.
 */
export function configureWindowClose(
  window: ClosableWindow,
  options: {
    platform: NodeJS.Platform
    /** The app quits, or an update is being installed. */
    isEnding: () => boolean
    closePopups: () => void
    closeSideChat: () => void
    stopComputerUse: () => void
  },
): void {
  // A window hidden in native full screen leaves its Space black on macOS.
  const hide = () => {
    if (options.platform !== 'darwin' || !window.isFullScreen()) {
      window.hide()
      return
    }
    window.once('leave-full-screen', () => window.hide())
    window.setFullScreen(false)
  }
  window.on('close', (event) => {
    options.closePopups()
    options.closeSideChat()
    const hides = shouldHideWindowOnClose(options.isEnding())
    closeMainWindow(hides, event, { hide }, options.stopComputerUse)
  })
  window.on('closed', options.closeSideChat)
}

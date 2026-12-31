/**
 * Whether the main window is in front of the person, for the page's notifications: it has the
 * focus and the screen isn't locked.
 *
 * The page can't tell by itself. While a web page shown in it (a Browser tab) has the focus, the
 * page's own `document.hasFocus()` is false; and a window in front stays there behind the lock
 * screen, where nobody sees it.
 */
type FrontWindow = {
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  isFocused(): boolean
}

export class WindowFront {
  #locked = false
  #told: boolean | undefined
  readonly #window: () => FrontWindow | undefined
  readonly #tell: (front: boolean) => void

  constructor(window: () => FrontWindow | undefined, tell: (front: boolean) => void) {
    this.#window = window
    this.#tell = tell
  }

  get now(): boolean {
    const window = this.#window()
    return (
      !this.#locked &&
      window !== undefined &&
      !window.isDestroyed() &&
      window.isVisible() &&
      !window.isMinimized() &&
      window.isFocused()
    )
  }

  /** The screen was locked or the computer went to sleep, or it is back. */
  setLocked(locked: boolean): void {
    this.#locked = locked
    this.changed()
  }

  /** Something about the window changed: the page hears of it only when it means something. */
  changed(): void {
    const front = this.now
    if (front === this.#told) return
    this.#told = front
    this.#tell(front)
  }

  /** A new page knows nothing yet. */
  pageLoaded(): void {
    this.#told = undefined
    this.changed()
  }
}

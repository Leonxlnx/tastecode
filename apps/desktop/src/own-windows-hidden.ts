/**
 * While an agent uses the computer its screenshots cannot show this app's own windows (the
 * person's other chats). The helper covers each of them with a plain box, whatever lies in front
 * of it, so with the app maximized the whole picture was one box and the agent worked blind.
 * Windows can leave a window out of captures instead: the picture then shows what lies in front
 * of it and under it. It holds for every capture on this computer, the person's own screen
 * sharing too, so it is taken back as soon as no agent uses the computer.
 */

/** The parts of a BrowserWindow this uses, so it can be tested without Electron. */
export type HideableWindow = {
  isDestroyed(): boolean
  setContentProtection(enable: boolean): void
}

/** The first Windows build that leaves a window out of captures; an older one draws it black, so
    there the helper's box, which says what it is, stays. */
const FIRST_BUILD = 19_041

export function canHideWindows(platform: string, systemVersion: string): boolean {
  return platform === 'win32' && Number(systemVersion.split('.')[2] ?? 0) >= FIRST_BUILD
}

export class OwnWindowsHidden<Window extends HideableWindow> {
  readonly #windows: () => readonly Window[]
  readonly #hidden = new Set<Window>()
  #hiding = false

  /** `windows`: the app's own windows now, without the pill (always left out of captures). */
  constructor(windows: () => readonly Window[]) {
    this.#windows = windows
  }

  /** Hides every window from captures, or shows those it hid again. */
  set(hiding: boolean): void {
    this.#hiding = hiding
    if (hiding) {
      this.update()
      return
    }
    for (const window of this.#hidden) if (!window.isDestroyed()) window.setContentProtection(false)
    this.#hidden.clear()
  }

  /** A window that opened meanwhile is hidden too. */
  update(): void {
    if (!this.#hiding) return
    for (const window of this.#windows()) {
      if (this.#hidden.has(window) || window.isDestroyed()) continue
      window.setContentProtection(true)
      this.#hidden.add(window)
    }
  }
}

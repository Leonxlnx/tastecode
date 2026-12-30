import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'

/**
 * The first start's own window on a Mac: small, on Apple's Liquid Glass (native/glass.m), in place
 * of the main one, which waits hidden behind it. At its end the glass grows into the main window's
 * place, the app comes up under it, and the glass clears. The page is apps/ui
 * src/features/onboard; its Welcome.tsx says from the main window whether the steps are due.
 *
 * Whatever goes wrong, the main window is shown: with no glass the steps stand in it.
 */
export const SETUP_SIZE = { width: 600, height: 480 }
/** `.f-onboard[data-own]` in apps/ui styles/features/onboard.css is as round. */
export const SETUP_RADIUS = 26
/**
 * On the clear glass: only as much as the words on it need over any window or picture. Much more,
 * and what is behind is gone: over something dark the light look was a flat grey.
 */
export const SETUP_TINT = {
  dark: [12 / 255, 12 / 255, 15 / 255, 0.58],
  light: [1, 1, 1, 0.5],
} as const
const TINT_MS = 200
/** How long a first launch waits for the page to say whether the steps are due. */
export const SETUP_WAIT_MS = 6_000
/** How long the setup's own page may take to have something to show. */
export const SETUP_READY_MS = 8_000

/** From the page being gone from the glass to the app standing there alone. */
export const SETUP_END = {
  grow: 760,
  /** The app starts to come up under the glass, which covers it by now, and takes this long. */
  mainAt: 620,
  main: 220,
  /** The glass starts to clear, and takes this long. */
  clearAt: 760,
  clear: 340,
}

/** native/glass.m, by the window's native handle. */
export type Glass = {
  pour: (handle: Buffer, radius: number) => 'liquid' | 'frosted' | 'none'
  tint: (handle: Buffer, r: number, g: number, b: number, a: number, ms: number) => void
  grow: (handle: Buffer, into: Buffer, ms: number) => void
  fade: (handle: Buffer, to: number, ms: number) => void
}

export function setupBounds(workArea: Rectangle): Rectangle {
  return {
    ...SETUP_SIZE,
    x: workArea.x + Math.round((workArea.width - SETUP_SIZE.width) / 2),
    // A little over the middle, where macOS puts its own.
    y: workArea.y + Math.round((workArea.height - SETUP_SIZE.height) * 0.42),
  }
}

export const setupWindowOptions = (): BrowserWindowConstructorOptions => ({
  ...SETUP_SIZE,
  show: false,
  transparent: true,
  backgroundColor: '#00000000',
  resizable: false,
  maximizable: false,
  fullscreenable: false,
  titleBarStyle: 'hiddenInset',
  trafficLightPosition: { x: 18, y: 17 },
})

type Shown = {
  isDestroyed: () => boolean
  isVisible: () => boolean
  getNativeWindowHandle: () => Buffer
  showInactive: () => void
  hide: () => void
  focus: () => void
  setOpacity: (opacity: number) => void
}
export type SetupMain = Shown & { isFullScreen: () => boolean }
export type SetupTarget = Shown & {
  show: () => void
  moveTop: () => void
  destroy: () => void
  setWindowButtonVisibility: (visible: boolean) => void
  on: (event: 'closed', listener: () => void) => unknown
}

export type SetupWindowHost = {
  glass: Glass | undefined
  main: () => SetupMain | undefined
  /** Makes the window with its page loading, and says when that has something to show. */
  create: () => { window: SetupTarget; ready: Promise<void> }
  /** Shows the main window as the app always does. */
  showMain: () => void
  /** Tells the main window's page that the steps' window was closed before its end. */
  tellClosed: () => void
  /** Keeps that the steps are under way, for a start after a quit in the middle of them. */
  setPending: (pending: boolean) => void
  reducedMotion: () => boolean
  dark: () => boolean
  /** The app is quitting: a window that closes with it was not closed by the person. */
  ending: () => boolean
  later?: (run: () => void, ms: number) => unknown
}

export type SetupWindow = ReturnType<typeof createSetupWindow>

export function createSetupWindow(host: SetupWindowHost) {
  const later = host.later ?? ((run: () => void, ms: number) => setTimeout(run, ms))
  let holding = false
  let setup: SetupTarget | undefined
  let ending = false
  /** The page took too long to say that the steps are due: the main window is up by now. */
  let late = false

  const tint = (window: SetupTarget, ms: number) => {
    const [r, g, b, a] = SETUP_TINT[host.dark() ? 'dark' : 'light']
    host.glass?.tint(window.getNativeWindowHandle(), r, g, b, a, ms)
  }

  const letGo = () => {
    if (!holding) return
    holding = false
    host.showMain()
  }

  const over = () => {
    setup = undefined
    ending = false
    host.setPending(false)
  }

  /** It can't be shown: away with it, and the steps come up in the main window. */
  const giveUp = (window: SetupTarget) => {
    over()
    if (!window.isDestroyed()) window.destroy()
    holding = false
    host.showMain()
    return false
  }

  return {
    /** A first launch: the main window is not shown before the page has said what it is. */
    hold(): void {
      if (!host.glass) return
      holding = true
      later(() => {
        late = holding && !setup
        letGo()
      }, SETUP_WAIT_MS)
    },

    /** Whether the main window has to stay hidden for now. */
    holdsMain: (): boolean => holding || (setup !== undefined && !ending),

    /** Brings the steps up in front, where they are up; else there is nothing to bring. */
    toFront(): boolean {
      if (!setup || setup.isDestroyed()) return false
      setup.show()
      setup.focus()
      return true
    },

    /** The page's steps are due. False: they come up in the main window. */
    async open(): Promise<boolean> {
      const main = host.main()
      if (setup) return true
      // A window that somebody has begun to look at is not taken away: the steps come up in it.
      if (late) {
        late = false
        return false
      }
      if (!host.glass || !main || main.isDestroyed() || main.isFullScreen()) {
        letGo()
        return false
      }
      const { window, ready } = host.create()
      setup = window
      window.on('closed', () => {
        if (setup !== window) return
        // Quit in the middle: they come up again with the next start, at the same step.
        if (host.ending()) {
          setup = undefined
          return
        }
        const early = !ending
        over()
        if (!early) return
        host.tellClosed()
        host.showMain()
      })
      if (host.glass.pour(window.getNativeWindowHandle(), SETUP_RADIUS) === 'none')
        return giveUp(window)
      tint(window, 0)
      host.setPending(true)
      const drawn = await Promise.race([
        ready.then(() => true),
        new Promise<boolean>((resolve) => later(() => resolve(false), SETUP_READY_MS)),
      ])
      if (setup !== window || window.isDestroyed()) return true
      if (!drawn) return giveUp(window)
      holding = false
      window.show()
      window.focus()
      if (!main.isDestroyed() && main.isVisible()) main.hide()
      return true
    },

    /** No steps are due. */
    none(): void {
      late = false
      letGo()
    },

    /** Light or dark was chosen, here or in the system. */
    look(): void {
      if (setup && !setup.isDestroyed()) tint(setup, TINT_MS)
    },

    /** The steps are through, and their page is gone from the glass. */
    finish(): void {
      const window = setup
      if (!window || ending) return
      const main = host.main()
      ending = true
      const end = () => {
        if (!window.isDestroyed()) window.destroy()
        if (setup === window) over()
      }
      if (!host.glass || !main || main.isDestroyed() || host.reducedMotion()) {
        host.showMain()
        end()
        return
      }
      const { glass } = host
      window.setWindowButtonVisibility(false)
      // Under the glass and not to be seen yet: its page draws while the glass grows.
      main.setOpacity(0)
      main.showInactive()
      window.moveTop()
      glass.grow(window.getNativeWindowHandle(), main.getNativeWindowHandle(), SETUP_END.grow)
      later(() => {
        if (!main.isDestroyed()) glass.fade(main.getNativeWindowHandle(), 1, SETUP_END.main)
      }, SETUP_END.mainAt)
      later(() => {
        if (!window.isDestroyed()) glass.fade(window.getNativeWindowHandle(), 0, SETUP_END.clear)
      }, SETUP_END.clearAt)
      later(() => {
        // Whatever became of the fades, the app stands there now.
        if (!main.isDestroyed()) main.setOpacity(1)
        end()
        host.showMain()
      }, SETUP_END.clearAt + SETUP_END.clear)
    },
  }
}

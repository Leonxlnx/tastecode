import {
  SEE_THROUGH_BACKGROUND,
  windowBackdropOptions,
  windowMaterialSupport,
  type WindowBackdropOptions,
} from './window-material.js'

/**
 * The main window as glass (Settings › Appearance › Glass): what is behind it shines through where the
 * page lets it, as Windows 11's acrylic or macOS's vibrancy. Off until somebody takes it, changed while
 * the app runs, and kept for the next start, so the window opens as it was. Every other window is plain.
 *
 * Two things in Electron decide how (both read in its sources, 43):
 * - The window's colour is also the page's base: it has to be clear while the window is glass and the
 *   page's ground again after, and `setBackgroundMaterial('none')` turns it white on its own.
 * - On macOS a window is drawn opaque for good unless it was made with vibrancy. So there every main
 *   window is made with it, and a plain one gives it back at once, before it is ever shown. Compared
 *   on macOS 26: neither its pixels nor its cost differ from those of a window made without.
 */
export type WindowGlass = { on: boolean; can: 'yes' | 'off' | 'no' }

/** What is asked of the main window. */
export type GlassWindow = {
  isDestroyed: () => boolean
  setBackgroundColor: (colour: string) => void
  setBackgroundMaterial: (material: 'acrylic' | 'none') => void
  setVibrancy: (type: 'under-window' | null) => void
}

export type WindowGlassHost = {
  platform: string
  systemVersion: string
  /** Transparency is switched off in the system's settings, or the person needs strong contrast. */
  plainOnly: () => boolean
  /** The ground of the page, for a window that is not glass. Asked first, it puts the kept look in place. */
  ground: () => string
  window: () => GlassWindow | undefined
  /** What was kept of the choice, and keeps it. */
  load: () => unknown
  save: (on: boolean) => void
  /** Tells the page that the system changed its mind. */
  tell: (glass: WindowGlass) => void
}

export function createWindowGlass(host: WindowGlassHost) {
  const support = windowMaterialSupport(host.platform, host.systemVersion)
  let wanted: boolean | undefined
  /** How the window is now; what it is made with counts. */
  let clear = false
  /** What the page knows of the system. */
  let told: WindowGlass['can'] | undefined

  const on = () => (wanted ??= host.load() === true)
  const state = (): WindowGlass => ({
    on: on(),
    can: support === 'none' ? 'no' : host.plainOnly() ? 'off' : 'yes',
  })
  const shown = () => on() && state().can === 'yes'
  const colour = () => (clear ? SEE_THROUGH_BACKGROUND : host.ground())

  /** Brings the window to what holds now; nothing where it already is. */
  const apply = () => {
    const window = host.window()
    if (!window || window.isDestroyed() || clear === shown()) return
    clear = !clear
    if (support === 'material') window.setBackgroundMaterial(clear ? 'acrylic' : 'none')
    // Closed first, then the glass behind it goes; the other way round when it opens.
    if (support === 'vibrancy' && clear) window.setVibrancy('under-window')
    window.setBackgroundColor(colour())
    if (support === 'vibrancy' && !clear) window.setVibrancy(null)
  }

  return {
    state(): WindowGlass {
      const now = state()
      told = now.can
      return now
    },
    set(next: boolean): WindowGlass {
      if (next !== on()) {
        wanted = next
        host.save(next)
      }
      apply()
      return state()
    },

    /** What the main window is made with. */
    options(): WindowBackdropOptions & { backgroundColor: string } {
      clear = shown()
      // Asked for glass too: the system draws it light or dark by the look that is kept, and it stands
      // there alone until the page has loaded.
      const ground = host.ground()
      return {
        ...(clear || support === 'vibrancy' ? windowBackdropOptions(host.platform, support) : {}),
        backgroundColor: clear ? SEE_THROUGH_BACKGROUND : ground,
      }
    },
    /** Called with the window `options` made, before it is shown. */
    made(window: GlassWindow): void {
      if (support === 'vibrancy' && !clear) window.setVibrancy(null)
    },

    /** The colour the main window has where its page is not, or not yet. */
    colour,

    /** The system's look, contrast or transparency may have changed. */
    systemChanged(): void {
      apply()
      const now = state()
      if (now.can !== told) host.tell(now)
      told = now.can
    },
  }
}

/**
 * What this OS can draw behind the window: a Windows 11 backdrop material,
 * macOS behind-window vibrancy, or nothing (Windows 10, Linux).
 */
export type WindowMaterialSupport = 'material' | 'vibrancy' | 'none'

/** Windows 11 22H2: the first build where Electron's backgroundMaterial takes effect. */
const FIRST_MATERIAL_BUILD = 22_621

export function windowMaterialSupport(
  platform: string,
  systemVersion: string,
): WindowMaterialSupport {
  if (platform === 'darwin') return 'vibrancy'
  if (platform !== 'win32') return 'none'
  // process.getSystemVersion() on Windows reads "10.0.<build>" for 10 and 11 alike.
  const build = Number(/^\d+\.\d+\.(\d+)/.exec(systemVersion)?.[1])
  return Number.isInteger(build) && build >= FIRST_MATERIAL_BUILD ? 'material' : 'none'
}

/** Fully transparent: the window colour while the page lets the OS material show. */
export const SEE_THROUGH_BACKGROUND = '#00000000'

/**
 * What the window and the page under everything the renderer draws are filled
 * with. Electron hands an explicit backgroundColor to the page as its base
 * colour, so an opaque one covers the acrylic or vibrancy completely, however
 * transparent the page's own CSS is. It is transparent while Window
 * translucency is on and this OS draws a material there; everywhere else the
 * window keeps the opaque colour the page paints, so nothing flashes through.
 */
export function windowBackgroundColor(
  opaque: string,
  seeThrough: boolean,
  support: WindowMaterialSupport,
): string {
  return seeThrough && support !== 'none' ? SEE_THROUGH_BACKGROUND : opaque
}

export type WindowBackdropOptions = {
  backgroundMaterial?: 'acrylic'
  vibrancy?: 'under-window'
  visualEffectState?: 'active'
}

/**
 * The system backdrop the main window is created with: Windows 11 acrylic
 * where it exists, macOS under-window vibrancy (kept active when unfocused so
 * side-by-side windows stay frosted rather than snapping to flat grey),
 * nothing elsewhere. Either one makes Electron create a translucent window,
 * which is what lets the material show where the page and window colour are
 * transparent.
 *
 * Never `transparent: true`: on Windows Electron then drops the window's
 * thick (resize) frame, so it can no longer be resized or snapped, and the
 * system frame is what draws the Windows 11 rounded corners and shadow.
 */
export function windowBackdropOptions(
  platform: string,
  support: WindowMaterialSupport,
): WindowBackdropOptions {
  if (platform === 'win32' && support === 'material') return { backgroundMaterial: 'acrylic' }
  if (platform === 'darwin' && support === 'vibrancy') {
    return { vibrancy: 'under-window', visualEffectState: 'active' }
  }
  return {}
}

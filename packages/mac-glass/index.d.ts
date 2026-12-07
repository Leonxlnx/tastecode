export type GlassOptions = {
  /** Corner radius of the glass, in points. */
  cornerRadius?: number
  /** 0 to 1: how much window colour tints the glass. Higher is less see-through. */
  tintOpacity?: number
}

/** True on macOS 26 or later with the addon built. */
export function isSupported(): boolean

/** Puts Liquid Glass behind the window's web contents. Returns false when unsupported. */
export function addGlass(nativeWindowHandle: Buffer, options?: GlassOptions): boolean

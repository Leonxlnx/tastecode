/**
 * The clouds that come with the app (Settings › Appearance › Background): what is behind it when
 * somebody switches the background on. One picture for each look, two plain files in
 * public/backdrop, so that public/theme-start.js can ask for them before anything else runs.
 *
 * What the veil has to know about them stands here, as `measured` (picture.ts) says it of the files.
 */
import type { Look } from '../../theme'
import type { Backdrop, BackdropSettings, Drawn } from './store'

export const CLOUDS = 'clouds'

/** Beside the page itself, whether that is opened from a file or a server. */
export const cloudsAt = (look: Look) => `./backdrop/clouds-${look}.webp`

const webp = (text: string) => `data:image/webp;base64,${text}`
/**
 * In the dark the light stands low: the bed of clouds is nearly white, the sky over it nearly black.
 * `open` is what its upper part is like, where the page's own words stand.
 */
const DARK = { bright: 237, dark: 6, busy: 0.02, mean: [59, 59, 86], open: 81 } as const
const LIGHT = { bright: 243, dark: 159, busy: 0.01, mean: [182, 200, 226] } as const

const LOOKS: Record<Look, Drawn> = {
  dark: {
    tone: DARK,
    sharp: DARK,
    small: webp(
      'UklGRvIAAABXRUJQVlA4IOYAAACQBQCdASowAB4APrVQnUonJSKmsBVaqOAWiUAWI/fJEU66yFpZleyxXKw8FFnr14HP3WMsAAD++TrP+mzwf6rdTLYQzmCCM7oL/0vhC+DTOJmhKWwjEUEb81/JGYd+8jT+Dj3kIybdy2W7M1cTni0XQc1qJtKYNFC5PWdVGDhGRKHHsPayJcFEWQiJ/b8kUDLR3d/8ASFsAuO6iQCi+iwUKM1AcOJxO6Yz2svpBeAzqyH/SyEs613LtPYUoJiG9WUSi95DAYFAqn41rCx3WQYp8svyIKSR6ZuVhQoxXVbiN3T2BX4IAA==',
    ),
  },
  light: {
    tone: LIGHT,
    sharp: LIGHT,
    small: webp(
      'UklGRrQAAABXRUJQVlA4IKgAAABQBQCdASowAB4APq1MnUmmJSKkNVgIAMAViUWwAI6oC88cmRrmL/pNGs8772nNKdNy12AA/u02P6cN+kzoyf+LuxEOR//BskG74Xz5bSEOtE89I6smio0k+8/QGWNoft3KN28GHT74qZNZta/QVa8GfC9SIon4CrFdsCN5j1J+L/yF6lqOzmRnqnXovBoE4VQQ6Cf5NyGRpx9ZXtSrLeJDHROT/s7QAAA=',
    ),
  },
}

/** Them from far away: what may be behind a window of glass, in Settings' small ones. */
export const behind: Record<Look, string> = { dark: LOOKS.dark.small, light: LOOKS.light.small }

export const cloudsWith = (settings: BackdropSettings): Backdrop => ({
  ...settings,
  id: CLOUDS,
  size: { width: 2560, height: 1600 },
  ...LOOKS.dark,
  light: LOOKS.light,
  made: true,
  soft: false,
})

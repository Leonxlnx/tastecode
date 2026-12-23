/**
 * What stands behind New chat, and who leads there: the chats' bands or a wallpaper. A theme says it
 * for its own wallpaper (`leads`, docs/THEMES.md) and the person over it (Settings › Appearance).
 * The two never lie over each other: where a wallpaper leads, the bands carry their words and come
 * apart where they turn, and where the bands lead no wallpaper is drawn at all.
 */
import { BUILT_IN_THEME_ID, type ThemeWallpaper } from '@harness/contracts'
import {
  onGradient,
  shownSource,
  takesOwn,
  useBackdrop,
  type BackdropSource,
} from '../backdrop/config'
import { usePictured } from '../backdrop/picture'
import { useThemeWallpaper } from '../themes'
import { useHomeLook, type HomeLook } from './config'

export interface HomeGround {
  /** `bands`: nothing but the page's own drawing. */
  behind: BackdropSource | 'theme'
  /** A wallpaper has the page's right side: the bands end where they turn, the list has a card. */
  open: boolean
}

export function groundOf({
  look,
  source,
  wallpaper,
  own: taken,
  pictured = true,
  roomy = true,
}: {
  look: HomeLook
  /** The person's background (backdrop/config.ts). */
  source: BackdropSource
  /** The theme's wallpaper. */
  wallpaper: ThemeWallpaper | undefined
  /** The person has taken a background of their own under this theme. */
  own: boolean
  /** Their picture is there, not only chosen. */
  pictured?: boolean
  /** The page is wide enough for a picture beside the words. */
  roomy?: boolean
}): HomeGround {
  const own = takesOwn(taken, source)
  if (wallpaper && !own) {
    // A theme's picture stands at the page's right. Where the words take nearly all of the width there
    // would only be a strip of it, cut off wherever the bands end: the page is the bands' alone.
    if (!roomy && wallpaper.kind !== 'colour') return { behind: 'bands', open: false }
    // A plain colour is only another paper: the bands lie on it.
    if (wallpaper.kind === 'colour') return { behind: 'theme', open: look === 'quiet' }
    if (look === 'quiet' || wallpaper.leads !== false) return { behind: 'theme', open: true }
    return { behind: 'bands', open: false }
  }
  // The bands are new to everybody: a background kept from before them stands behind the list only,
  // until the person takes one for this page.
  const behind = own || look === 'quiet' ? source : 'bands'
  if (behind === 'off' && look === 'bands') return { behind: 'bands', open: false }
  const there = behind !== 'bands' && behind !== 'off' && (behind !== 'picture' || pictured)
  return { behind, open: there }
}

/** A page as wide as this has room for a theme's picture: a window of about 1000 with its sidebar. */
const ROOMY = 720

/** `width`: the page's, where it is known. */
export function useHomeGround(look: HomeLook, width?: number): HomeGround {
  const source = shownSource(useBackdrop())
  const { wallpaper, own } = useThemeWallpaper()
  const pictured = usePictured()
  const roomy = !width || width >= ROOMY
  return groundOf({ look, source, wallpaper, own, pictured, roomy })
}

/** What can stand quietly behind a chat (Settings › Appearance › Behind chats), or nothing. */
export function behindChats({
  theme,
  ...from
}: Parameters<typeof groundOf>[0] & { theme: string }): Exclude<
  HomeGround['behind'],
  'bands' | 'off'
> | null {
  const { source, wallpaper } = from
  if (wallpaper && !takesOwn(from.own, source)) return wallpaper.kind === 'colour' ? null : 'theme'
  if (source === 'off') return null
  const { behind } = groundOf(from)
  // The app's own bands have a picture of their colours; a theme that has no wallpaper has none, and
  // whoever had a picture or a pattern before the bands never had the gradient behind a chat.
  if (behind === 'bands' || behind === 'off')
    return theme === BUILT_IN_THEME_ID && onGradient(source) ? 'gradient' : null
  return behind === 'picture' && from.pictured === false ? null : behind
}

export function useBehindChats() {
  const look = useHomeLook()
  const source = shownSource(useBackdrop())
  const { theme, wallpaper, own } = useThemeWallpaper()
  const pictured = usePictured()
  return behindChats({ look, source, wallpaper, own, pictured, theme: theme.id })
}

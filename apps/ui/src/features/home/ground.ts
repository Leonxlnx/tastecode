/**
 * What stands behind New chat, and who leads there: the chats' bands or a wallpaper. A theme says it
 * for its own wallpaper (`leads`, docs/THEMES.md) and the person over it (Settings › Appearance).
 * The two never lie over each other: where a wallpaper leads, the bands carry their words and come
 * apart where they turn, and where the bands lead no wallpaper is drawn at all.
 */
import type { ThemeWallpaper } from '@harness/contracts'
import { shownSource, useBackdrop, type BackdropSource } from '../backdrop/config'
import { useThemeWallpaper } from '../themes'
import type { HomeLook } from './config'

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
  own,
}: {
  look: HomeLook
  /** The person's background (backdrop/config.ts). */
  source: BackdropSource
  /** The theme's wallpaper. */
  wallpaper: ThemeWallpaper | undefined
  /** The person has taken a background of their own under this theme. */
  own: boolean
}): HomeGround {
  if (wallpaper && !own) {
    // A plain colour is only another paper: the bands lie on it.
    if (wallpaper.kind === 'colour') return { behind: 'theme', open: look === 'quiet' }
    if (look === 'quiet' || wallpaper.leads !== false) return { behind: 'theme', open: true }
    return { behind: 'bands', open: false }
  }
  // The bands are new to everybody: a background kept from before them stands behind the list only,
  // until the person takes one for this page.
  const behind = own || look === 'quiet' ? source : 'bands'
  if (behind === 'off' && look === 'bands') return { behind: 'bands', open: false }
  return { behind, open: behind !== 'bands' && behind !== 'off' }
}

export function useHomeGround(look: HomeLook): HomeGround {
  const source = shownSource(useBackdrop())
  const { wallpaper, own } = useThemeWallpaper()
  return groundOf({ look, source, wallpaper, own })
}

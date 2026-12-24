import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { useBackdrop } from '../backdrop/config'
import { GRADIENT_PICTURES } from '../backdrop/GradientBackdrop'
import { usePictureUrl } from '../backdrop/PictureBackdrop'
import { useShownLook, useThemeWallpaper } from '../themes'
import { WallpaperPicture } from '../themes/ThemePicture'
import { useHomeColours } from './colours'
import { HOME_LOOKS, setHomeLook, useHomeLook, type HomeLook } from './config'
import { useHomeGround } from './ground'
import { groundCss, HomePicture } from './HomePicture'

/** What stands behind the page now, small: the theme's wallpaper or the person's picture. */
function Behind({ look }: { look: HomeLook }) {
  const { behind } = useHomeGround(look)
  const { theme } = useThemeWallpaper()
  const shown = useShownLook()
  const cfg = useBackdrop()
  const own = usePictureUrl()
  if (behind === 'theme') return <WallpaperPicture theme={theme} look={shown} />
  const picture =
    behind === 'gradient' ? GRADIENT_PICTURES[cfg.look] : behind === 'picture' ? own : null
  return picture && <img src={picture} alt="" draggable={false} />
}

/** One of the two pages as it would be now, in the theme that is on. */
function Picture({ look }: { look: HomeLook }) {
  const colours = useHomeColours()
  const { open } = useHomeGround(look)
  const { wallpaper } = useThemeWallpaper()
  const shade = wallpaper && wallpaper.kind !== 'colour' ? wallpaper.shade : 0
  return (
    <span
      className="f-home-mini"
      style={{ background: groundCss(colours), '--tp-shade': `${shade}%` } as CSSProperties}
      aria-hidden
    >
      <Behind look={look} />
      <HomePicture look={look} colours={colours} open={open} />
    </span>
  )
}

/** A row of pictures to choose one of: one stop for Tab, and the arrow keys choose. */
function Tiles<Id extends string>({
  label,
  tiles,
  value,
  onChange,
  picture,
  className,
}: {
  label: string
  tiles: readonly { id: Id; label: string }[]
  value: Id
  onChange: (id: Id) => void
  picture: (id: Id) => ReactNode
  className: string
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const at = tiles.findIndex((one) => one.id === value)
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = (at + step + tiles.length) % tiles.length
    onChange(tiles[next]!.id)
    refs.current[next]?.focus()
  }
  return (
    <div
      className={`yl-bg__looks ${className}`}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {tiles.map((one, i) => (
        <button
          key={one.id}
          ref={(el) => {
            refs.current[i] = el
          }}
          type="button"
          role="radio"
          aria-checked={i === at}
          tabIndex={i === at ? 0 : -1}
          className="yl-bg__look"
          onClick={() => onChange(one.id)}
        >
          {picture(one.id)}
          <span>{one.label}</span>
        </button>
      ))}
    </div>
  )
}

/** Settings › Appearance › New chat page: which of the two it is, as small pictures of them. */
export function HomeSetting() {
  return (
    <Tiles
      label="New chat page"
      className="f-home-mini__looks"
      tiles={HOME_LOOKS}
      value={useHomeLook()}
      onChange={setHomeLook}
      picture={(id) => <Picture look={id} />}
    />
  )
}

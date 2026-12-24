/**
 * A theme as a small picture of the app: the sidebar and the New chat page, whose bands, prompt bar
 * and wallpaper are the page's own drawing (features/home) in the theme's colours. Drawn from the
 * same values as the app itself, so a picture cannot promise what the theme does not hold.
 */
import type { Theme } from '@harness/contracts'
import { BUILT_IN_THEME_ID } from '@harness/contracts'
import { paintOf, type ThemeColours } from '@harness/themes'
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Look } from '../../theme'
import { shownSource, useBackdrop } from '../backdrop/config'
import { GradientBackdrop, GRADIENT_PICTURES } from '../backdrop/GradientBackdrop'
import { usePictured } from '../backdrop/picture'
import { usePictureUrl } from '../backdrop/PictureBackdrop'
import { useHomeLook } from '../home/config'
import { groundOf } from '../home/ground'
import { HomePicture } from '../home/HomePicture'
import { homeColoursOf } from '../home/palette'
import { useSliderValues } from './index'
import { askShot, moveShot, shotKey, SMALL, type Frame } from './shots'
import { ownBackgroundOf, themePicture } from './store'
import '../../styles/features/themes.css'

const PatternBackdrop = lazy(() =>
  import('../backdrop/Backdrop').then((m) => ({ default: m.Backdrop })),
)

/** A pointer that only crosses a picture starts nothing. */
const SETTLE_MS = 120

const NAMES = {
  '--tp-side': 'sidebar',
  '--tp-page': 'base',
  '--tp-line': 'line',
  '--tp-row': 'text-faint',
  '--tp-on': 'selected',
  '--tp-text': 'text',
  '--tp-frame': 'frame',
  '--tp-prompt': 'prompt',
  '--tp-edge': 'prompt-edge',
} satisfies Record<string, keyof ThemeColours>

/** The look a picture shows: the one on the page, or the only one the theme has. */
export const pictureLook = (theme: Theme, shown: Look): Look =>
  theme.sides[shown] ? shown : theme.sides.dark ? 'dark' : 'light'

export function ThemePicture({
  theme,
  look,
  moving = false,
}: {
  theme: Theme
  look: Look
  moving?: boolean
}) {
  const page = useHomeLook()
  const source = shownSource(useBackdrop())
  const pictured = usePictured()
  const paint = paintOf(theme, look)
  const side = theme.sides[look]
  if (!paint || !side) return <span className="yl-tp" data-broken="" aria-hidden />
  const wallpaper = side.wallpaper
  const { behind, open } = groundOf({
    look: page,
    source,
    wallpaper,
    own: ownBackgroundOf(theme.id),
    pictured,
  })
  const style = {
    '--tp-round': paint.corners ?? 1,
    // The app's own look sends with its ink (css.ts gives every other one its accent there).
    '--tp-send': paint.colours[theme.id === BUILT_IN_THEME_ID ? 'text' : 'accent'],
    '--tp-shade': wallpaper && wallpaper.kind !== 'colour' ? `${wallpaper.shade}%` : '0%',
    ...Object.fromEntries(
      Object.entries(NAMES).map(([token, name]) => [token, paint.colours[name]]),
    ),
  } as CSSProperties
  return (
    <span className="yl-tp" style={style} data-look={look} aria-hidden>
      <span className="yl-tp__side">
        <i data-short="" />
        <i data-on="" />
        <i />
        <i data-short="" />
      </span>
      <span className="yl-tp__page">
        {behind === 'theme' && <WallpaperPicture theme={theme} look={look} moving={moving} />}
        {behind !== 'theme' && open && <OwnBackground look={look} moving={moving} />}
        <HomePicture
          look={page}
          colours={homeColoursOf(paint.colours, paint.grain)}
          open={open}
          shape="beside"
        />
      </span>
    </span>
  )
}

/**
 * A look's wallpaper, small: its still colour at once, then a picture of it, which moves while
 * `moving`. What cannot be drawn on this computer stays the still colour, as it does behind a page.
 */
export function WallpaperPicture({
  theme,
  look,
  moving = false,
}: {
  theme: Theme
  look: Look
  moving?: boolean
}) {
  const sliders = useSliderValues(theme, look)
  const wallpaper = theme.sides[look]?.wallpaper
  if (!wallpaper) return null
  return (
    <span className="yl-tp__wall" style={{ background: wallpaper.still }}>
      {wallpaper.kind === 'program' && (
        <Program
          // A new slider keeps the picture there is until the next is drawn; the night's may not
          // stand in a light frame meanwhile.
          key={look}
          shown={shotKey({ theme, look, sliders })}
          theme={theme}
          look={look}
          sliders={sliders}
          moving={moving}
        />
      )}
      {wallpaper.kind === 'picture' && <OwnPicture theme={theme} name={wallpaper.picture} />}
    </span>
  )
}

/**
 * As many dots as it has on the screen: a browser makes a larger canvas small in one rough step, and
 * thin lines come out as dots. It covers its frame, so the longer way counts.
 */
function sizeIn({ clientWidth, clientHeight }: HTMLElement): typeof SMALL {
  const shape = SMALL.width / SMALL.height
  const width = Math.max(clientWidth, clientHeight * shape) * devicePixelRatio
  if (!(width > 0) || width > SMALL.width) return SMALL
  return { width: Math.round(width), height: Math.round(width / shape) }
}

function Program({
  shown,
  theme,
  look,
  sliders,
  moving,
}: {
  shown: string
  theme: Theme
  look: Look
  sliders: Readonly<Record<string, number>>
  moving: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const put = ({ picture }: Frame) => {
    const el = canvas.current
    if (!el) return
    if (!('ready' in el.dataset)) Object.assign(el, sizeIn(el))
    const paint = el.getContext('2d')
    if (!paint) return
    // A moving one comes as large as its page.
    paint.imageSmoothingQuality = 'high'
    paint.drawImage(picture, 0, 0, el.width, el.height)
    el.dataset['ready'] = ''
  }
  // What is drawn is named by `shown`; the values themselves are new with every render.
  useEffect(
    () => askShot({ theme, look, sliders }, (frame) => frame && put(frame)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown],
  )
  useEffect(() => {
    if (!moving || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let stop: (() => void) | undefined
    const start = setTimeout(() => (stop = moveShot({ theme, look, sliders }, put)), SETTLE_MS)
    return () => {
      clearTimeout(start)
      stop?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, moving])
  return <canvas ref={canvas} />
}

function OwnPicture({ theme, name }: { theme: Theme; name: string }) {
  const [url, setUrl] = useState<string>()
  const version = theme.pictures.find((one) => one.name === name)?.version
  useEffect(() => {
    let made: string | undefined
    let gone = false
    themePicture(theme.id, name).then(
      (blob) => {
        if (!gone) setUrl((made = URL.createObjectURL(blob)))
      },
      () => undefined,
    )
    return () => {
      gone = true
      if (made) URL.revokeObjectURL(made)
    }
  }, [theme.id, name, version])
  return url ? <img src={url} alt="" draggable={false} data-ready="" /> : null
}

/** The background the person took for this theme's page (Settings › Appearance). */
function OwnBackground({ look, moving }: { look: Look; moving: boolean }) {
  const cfg = useBackdrop()
  const picture = usePictureUrl()
  if (cfg.source === 'gradient')
    return (
      <span className="yl-tp__wall">
        {look === 'light' || (moving && !cfg.still) ? (
          // By day the shader draws a pale version of its own, which no picture of it shows.
          <GradientBackdrop look={cfg.look} alive={moving && !cfg.still} />
        ) : (
          <img src={GRADIENT_PICTURES[cfg.look]} alt="" draggable={false} data-ready="" />
        )}
      </span>
    )
  if (cfg.source === 'pattern' && cfg.amount > 0)
    return (
      <span className="yl-tp__wall">
        <Suspense fallback={null}>
          <PatternBackdrop surface="swatch" config={cfg} />
        </Suspense>
      </span>
    )
  if (cfg.source === 'picture' && picture)
    return (
      <span className="yl-tp__wall">
        <img src={picture} alt="" draggable={false} data-ready="" />
      </span>
    )
  return null
}

import { Fragment } from 'react'
import type { HomeLook } from './config'
import { bandPath, homeLayout, quietLayout, type HomeLayout } from './layout'
import { Light } from './Light'
import { bandSteps, css, inkOn, levelPart, type HomeColours, type Tone } from './palette'
import '../../styles/features/home.css'

/** The page in a window of this size, scaled down to the picture's width: whole, or beside the
    window's sidebar (features/themes/ThemePicture.tsx). A cell is two pixels of the picture: as
    fine as it can be and still be seen. */
const PAGES = {
  whole: { width: 1600, height: 1000, box: 150, cell: 8.14 },
  beside: { width: 1280, height: 888, box: 150, cell: 18 },
} as const
type Shape = keyof typeof PAGES
const layoutsOf = (shape: Shape) => {
  const space = { ...PAGES[shape], count: 5 }
  return { bands: homeLayout(space), quiet: quietLayout(space) }
}
const LAYOUTS = { whole: layoutsOf('whole'), beside: layoutsOf('beside') }

/** How long the titles are, of the box's width. */
const LONG = [0.86, 0.6, 0.72, 0.46, 0.58]
const LONG_NAME = [0.6, 0.34, 0.42, 0.28, 0.38]

function Bands({
  layout,
  height,
  cell,
  colours,
  look,
  open,
}: {
  layout: HomeLayout
  height: number
  cell: number
  colours: HomeColours
  look: HomeLook
  open: boolean
}) {
  const bare = look === 'quiet'
  const tone: Tone = bare ? 'bare' : 'rest'
  return layout.bands.map((band) => {
    const steps = bandSteps(colours, band.index, tone)
    const under = band.index && !bare ? { ...band, inner: band.inner - 6 } : band
    return (
      <span
        key={band.index}
        className="f-home__shape"
        style={{
          zIndex: layout.bands.length - band.index,
          clipPath: `path("${bandPath(layout, under, height)}")`,
          // A little way under the light: scaled down, an edge at the very place leaves a line.
          background: bare ? undefined : levelPart(steps[0]!, layout.cx + 8, open),
        }}
      >
        <Light
          band={{
            inner: band.inner,
            outer: band.outer,
            peak: (bare ? 8.6 : 13.4) - band.index * 0.2,
            steps,
            below: height - layout.cy,
            cell: cell * (colours.grain ?? 1),
            open: open && !bare,
            hole: layout.hole,
            squeeze: layout.squeeze,
          }}
          layout={layout}
        />
      </span>
    )
  })
}

/**
 * New chat, small: the real page's own figure in any colours, for a tile in Settings and for the
 * picture of a theme. `open`: a wallpaper leads, which whoever shows this puts behind it.
 */
export function HomePicture({
  look,
  colours,
  open,
  shape = 'whole',
}: {
  look: HomeLook
  colours: HomeColours
  open: boolean
  shape?: Shape
}) {
  const { width, height, box, cell } = PAGES[shape]
  const layout = LAYOUTS[shape][look]
  const quiet = look === 'quiet'
  return (
    <span className="f-home-mini__page" data-shape={shape} style={{ width, height }} aria-hidden>
      {(!quiet || !open) && (
        <Bands
          layout={layout}
          height={height}
          cell={cell}
          colours={colours}
          look={look}
          open={open}
        />
      )}
      {layout.bands.map((band, i) => {
        const high = quiet ? (i ? 16 : 38) : band.title * 0.5
        return (
          <Fragment key={band.index}>
            <i
              className="f-home-mini__title"
              style={{
                left: layout.gap + (quiet ? 16 : 0),
                top: band.top + (quiet ? band.height / 2 - (i ? 8 : 30) : (band.height - high) / 2),
                width: layout.box * (quiet ? LONG_NAME[i]! : LONG[i]!),
                height: high,
                opacity: quiet ? (i ? 0.62 : 0.94) : 0.94 - i * 0.12,
                background: quiet ? undefined : css(inkOn(colours, i, 'rest').ink),
              }}
            />
            {quiet && (
              <i
                className="f-home-mini__title"
                style={{
                  left: layout.gap + layout.box - 56,
                  top: band.top + band.height / 2 - 8,
                  width: 40,
                  height: 16,
                  opacity: 0.3,
                }}
              />
            )}
          </Fragment>
        )
      })}
      <i
        className="f-home-mini__box"
        style={{
          left: layout.gap,
          width: layout.box,
          top: height - layout.gap - box,
          height: box,
        }}
      />
    </span>
  )
}

export const groundCss = (colours: HomeColours) => css(colours.ground)

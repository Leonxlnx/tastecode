import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Heading } from '../../Settings'
import { shownSource, useBackdrop } from '../backdrop/config'
import { GRADIENT_PICTURES } from '../backdrop/GradientBackdrop'
import { usePictureUrl } from '../backdrop/PictureBackdrop'
import { coloursAt, useHomeColours } from './colours'
import {
  HOME_LOOKS,
  HOME_PALETTES,
  setHomeLook,
  setHomePalette,
  useHomeLook,
  useHomePalette,
  type HomeLook,
  type HomePalette,
} from './config'
import { bandPath, homeLayout, quietLayout, type HomeLayout } from './layout'
import { Light } from './Light'
import { bandSteps, css, rampOf, type HomeColours, type Tone } from './palette'
import '../../styles/features/home.css'

/** The pictures are the real page's own figure in a window of this size, scaled down. */
const PAGE = { width: 1600, height: 1000, box: 150 }
const BANDS = homeLayout({ ...PAGE, count: 5 })
const QUIET = quietLayout({ ...PAGE, count: 5 })
const FLOOR = PAGE.height - BANDS.gap - PAGE.box
/** A cell there, so that it is about three pixels of the picture; in a palette's, which are small,
    and in a palette's with Quiet's arcs, which are nearer. */
const CELL = 18
const SWATCH_CELL = { bands: 28, quiet: 16 }
/** How long the titles are, of the box's width. */
const LONG = [0.86, 0.6, 0.72, 0.46, 0.58]
const LONG_NAME = [0.6, 0.34, 0.42, 0.28, 0.38]

const Box = () => (
  <i
    className="f-home-mini__box"
    style={{ left: BANDS.gap, width: BANDS.box, top: FLOOR, height: PAGE.box }}
  />
)

function Figure({
  colours,
  look,
  cell = CELL,
}: {
  colours: HomeColours
  look: HomeLook
  cell?: number
}) {
  const bare = look === 'quiet'
  const tone: Tone = bare ? 'bare' : 'rest'
  const layout: HomeLayout = bare ? QUIET : BANDS
  return layout.bands.map((band) => {
    const steps = bandSteps(colours, band.index, tone)
    const under = band.index && !bare ? { ...band, inner: band.inner - 6 } : band
    return (
      <span
        key={band.index}
        className="f-home__shape"
        style={{
          zIndex: layout.bands.length - band.index,
          clipPath: `path("${bandPath(layout, under, PAGE.height)}")`,
          background: bare ? undefined : rampOf(steps[0]!, colours.ground, layout.cx),
        }}
      >
        <Light
          band={{
            inner: band.inner,
            outer: band.outer,
            peak: (bare ? 8.6 : 13.4) - band.index * 0.2,
            steps,
            below: PAGE.height - layout.cy,
            cell,
          }}
          layout={layout}
        />
      </span>
    )
  })
}

const Page = ({ colours, children }: { colours: HomeColours; children: ReactNode }) => (
  <span className="f-home-mini" style={{ background: css(colours.ground) }} aria-hidden>
    {children}
  </span>
)

function ChatsPicture() {
  const colours = useHomeColours()
  return (
    <Page colours={colours}>
      <span className="f-home-mini__page">
        <Figure colours={colours} look="bands" />
        {BANDS.bands.map((band, i) => {
          const high = band.title * 0.5
          return (
            <i
              key={band.index}
              className="f-home-mini__title"
              style={{
                left: BANDS.gap,
                top: band.top + (band.height - high) / 2,
                width: BANDS.box * LONG[i]!,
                height: high,
                opacity: 0.94 - i * 0.12,
              }}
            />
          )
        })}
        <Box />
      </span>
    </Page>
  )
}

function QuietPicture() {
  const colours = useHomeColours()
  const { source, look } = useBackdrop()
  const own = usePictureUrl()
  const picture =
    source === 'gradient' ? GRADIENT_PICTURES[look] : source === 'picture' ? own : null
  return (
    <Page colours={colours}>
      {picture && <img src={picture} alt="" draggable={false} />}
      <span className="f-home-mini__page">
        {source === 'bands' && <Figure colours={colours} look="quiet" />}
        {QUIET.bands.map((band, i) => (
          <Fragment key={band.index}>
            <i
              className="f-home-mini__title"
              style={{
                left: BANDS.gap + 16,
                top: band.top + band.height / 2 - (i ? 8 : 30),
                width: BANDS.box * LONG_NAME[i]!,
                height: i ? 16 : 38,
                opacity: i ? 0.62 : 0.94,
              }}
            />
            <i
              className="f-home-mini__title"
              style={{
                left: BANDS.gap + BANDS.box - 56,
                top: band.top + band.height / 2 - 8,
                width: 40,
                height: 16,
                opacity: 0.3,
              }}
            />
          </Fragment>
        ))}
        <Box />
      </span>
    </Page>
  )
}

/** A palette on the page that is chosen, near its bend, in the colours the tile itself wears. */
function PalettePicture({ id }: { id: HomePalette }) {
  // The page's own colours, read again when the theme changes: then these have changed too.
  const page = useHomeColours()
  const look = useHomeLook()
  const tile = useRef<HTMLSpanElement>(null)
  const [colours, setColours] = useState(page)
  useLayoutEffect(() => {
    if (tile.current) setColours(coloursAt(tile.current))
  }, [page])
  return (
    <span ref={tile} data-home={id} className="f-home-mini__swatch" aria-hidden>
      <Page colours={colours}>
        <span className="f-home-mini__page f-home-mini__page--bend" data-look={look}>
          <Figure key={look} colours={colours} look={look} cell={SWATCH_CELL[look]} />
        </span>
      </Page>
    </span>
  )
}

const PICTURES: Record<HomeLook, () => ReactNode> = {
  bands: ChatsPicture,
  quiet: QuietPicture,
}

interface Tile<Id extends string> {
  id: Id
  label: string
}

/** A row of pictures to choose one of: one stop for Tab, and the arrow keys choose. */
function Tiles<Id extends string>({
  label,
  tiles,
  value,
  onChange,
  picture,
  className,
  style,
}: {
  label: string
  tiles: readonly Tile<Id>[]
  value: Id
  onChange: (id: Id) => void
  picture: (id: Id) => ReactNode
  className: string
  style?: CSSProperties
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
      style={style}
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

/** Settings › Appearance: which New chat page, as two small pictures of it, and in which colours. */
export function HomeSetting() {
  const look = useHomeLook()
  const palette = useHomePalette()
  const source = shownSource(useBackdrop())
  // Behind a wallpaper there is nothing of the page's own colours to see.
  const coloured = look === 'bands' || source === 'bands'
  return (
    <>
      <Heading title="New chat page" />
      <div className="yl-set__sheet">
        <div className="yl-set__card yl-bg__card">
          <Tiles
            label="New chat page"
            className="f-home-mini__looks"
            tiles={HOME_LOOKS}
            value={look}
            onChange={setHomeLook}
            picture={(id) => {
              const Picture = PICTURES[id]
              return <Picture />
            }}
          />
        </div>
      </div>
      {coloured && (
        <>
          <Heading title="Colours" />
          <div className="yl-set__sheet">
            <div className="yl-set__card yl-bg__card">
              <Tiles
                label="Colours"
                className="f-home-mini__looks f-home-mini__looks--palettes"
                tiles={HOME_PALETTES}
                value={palette}
                onChange={setHomePalette}
                picture={(id) => <PalettePicture id={id} />}
              />
            </div>
          </div>
        </>
      )}
    </>
  )
}

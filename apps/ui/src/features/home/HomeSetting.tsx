import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Heading } from '../../Settings'
import { GRADIENT_PICTURES } from '../backdrop/GradientBackdrop'
import { useBackdrop } from '../backdrop/config'
import { usePictureUrl } from '../backdrop/PictureBackdrop'
import { useHomeColours } from './colours'
import { HOME_LOOKS, setHomeLook, useHomeLook, type HomeLook } from './config'
import { bandPath, type HomeLayout } from './layout'
import { Light } from './Light'
import { bandSteps, css, RAISED, REST } from './palette'
import '../../styles/features/home.css'

/** A page the size of a stamp, 320 wide, with the real one's shape. */
const HIGH = 200
const EDGES = [16, 54, 82, 105, 127, 149]
const MINI: HomeLayout = {
  gap: 13,
  box: 134,
  cx: 143,
  cy: 162,
  column: 134,
  bands: EDGES.slice(1).map((outer, index) => ({
    index,
    inner: EDGES[index]!,
    outer,
    top: 162 - outer,
    height: outer - EDGES[index]!,
    title: [12, 9, 7][Math.min(index, 2)]!,
    meta: 3,
  })),
}

function ChatsPicture() {
  const colours = useHomeColours()
  return (
    <span className="f-home-mini" style={{ background: css(colours.ground) }} aria-hidden>
      <span className="f-home-mini__page">
        {MINI.bands.map((band) => {
          const steps = bandSteps(colours, band.index)
          const base = band.index ? REST : RAISED
          return (
            <span
              key={band.index}
              className="f-home__shape"
              style={{
                zIndex: MINI.bands.length - band.index,
                clipPath: `path("${bandPath(MINI, band.index ? { ...band, inner: band.inner - 1 } : band, HIGH)}")`,
                background: css(steps[base]!),
              }}
            >
              <Light
                band={{
                  inner: band.inner,
                  outer: band.outer,
                  base,
                  peak: 8.4 - band.index * 0.3,
                  steps,
                  below: HIGH - MINI.cy,
                  cell: 2,
                }}
                layout={MINI}
              />
              <span
                className="f-home-mini__title"
                style={{
                  left: MINI.gap,
                  top: band.top + (band.height - band.title) / 2,
                  width: [118, 92, 104, 70, 84][band.index],
                  height: band.title,
                  opacity: 0.94 - band.index * 0.13,
                }}
              />
            </span>
          )
        })}
        <span
          className="f-home-mini__box"
          style={{ left: MINI.gap, width: MINI.box, top: 159, bottom: 13 }}
        />
      </span>
    </span>
  )
}

function QuietPicture() {
  const colours = useHomeColours()
  const cfg = useBackdrop()
  const own = usePictureUrl()
  const picture =
    cfg.source === 'gradient' ? GRADIENT_PICTURES[cfg.look] : cfg.source === 'picture' ? own : null
  return (
    <span className="f-home-mini" style={{ background: css(colours.ground) }} aria-hidden>
      {picture && <img src={picture} alt="" draggable={false} />}
      <span className="f-home-mini__page">
        <span className="f-home-mini__list" style={{ left: 13, width: 134, top: 92, height: 60 }}>
          {[84, 62, 74, 50].map((width) => (
            <i key={width} style={{ width }} />
          ))}
        </span>
        <span className="f-home-mini__box" style={{ left: 13, width: 134, top: 159, bottom: 13 }} />
      </span>
    </span>
  )
}

const PICTURES: Record<HomeLook, () => ReactNode> = {
  bands: ChatsPicture,
  quiet: QuietPicture,
}

/** Settings › Appearance: which New chat page, as two small pictures of it. */
export function HomeSetting() {
  const look = useHomeLook()
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const at = HOME_LOOKS.findIndex((one) => one.id === look)
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = (at + step + HOME_LOOKS.length) % HOME_LOOKS.length
    setHomeLook(HOME_LOOKS[next]!.id)
    refs.current[next]?.focus()
  }
  return (
    <>
      <Heading title="New chat page" />
      <div className="yl-set__sheet">
        <div className="yl-set__card yl-bg__card">
          <div
            className="yl-bg__looks f-home-mini__looks"
            role="radiogroup"
            aria-label="New chat page"
            onKeyDown={onKeyDown}
          >
            {HOME_LOOKS.map((one, i) => {
              const Picture = PICTURES[one.id]
              return (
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
                  onClick={() => setHomeLook(one.id)}
                >
                  <Picture />
                  <span>{one.label}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </>
  )
}

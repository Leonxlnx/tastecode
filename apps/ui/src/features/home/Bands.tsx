import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { reducedMotion } from '../../pages/motion'
import { Tip } from '../../Tip'
import type { HomeEntry } from './data'
import { lineOf, Mark, nameOf, Said, StartMark } from './entry'
import { onListKey } from './keys'
import {
  bandPath,
  fitTitle,
  metaGap,
  sayFor,
  trackingOf,
  wordsHeight,
  TITLE_LINE,
  type HomeBand,
  type HomeLayout,
  type TitleFit,
} from './layout'
import { Light } from './Light'
import type { PaintBand } from './paint'
import { bandSteps, css, INK, isDark, STEPS, type HomeColours, type Tone } from './palette'
import { Rename } from './Rename'
import { measureTitle } from './words'

/** How far a band is drawn below the page's edge: its foot is never seen, also as it opens. */
export const BELOW = 96
/** The most light each band gets, from the one at the chat box outwards. */
const PEAKS = [7.9, 8.7, 8.5, 8.1, 7.7] as const
const GLIDE = 'cubic-bezier(0.25, 1, 0.5, 1)'
/** A rename field stands this far out around the title, which stays where it was. */
const FIELD = 12
const FIELD_OVER = 8

/** What a band's colour says of what is on it (palette.ts). */
export function toneOf(entry: HomeEntry | undefined, chats: boolean, first = false): Tone {
  if (!entry) return 'rest'
  // Ways to begin have the colours to themselves on a first start, and stand back beside chats.
  if (entry.kind === 'start') return chats ? 'start' : first ? 'news' : 'rest'
  if (entry.reason === 'latest') return 'rest'
  return entry.reason === 'failed' ? 'news' : entry.reason
}

function peakOf(index: number, entry: HomeEntry | undefined, tone: Tone): number {
  const peak = PEAKS[index] ?? 7.7
  if (tone === 'waiting') return peak + 1
  return tone === 'start' || (entry?.kind === 'chat' && entry.away) ? peak * 0.82 : peak
}

interface Placed {
  entry: HomeEntry
  band: HomeBand
  tone: Tone
  fit: TitleFit
  /** The first letter's own space on its left, in px. */
  side: number
}

const wordsOf = (root: HTMLElement, index: number) =>
  root.querySelector<HTMLElement>(`[data-slot="${index}"] > .f-home__words`)

/** How high the bands stand on the page's left edge, from the box to the last one. */
const spanOf = ({ bands }: HomeLayout) => (bands.length ? bands.at(-1)!.outer - bands[0]!.inner : 0)

export function Bands({
  entries,
  layout,
  height,
  colours,
  cell,
  family,
  idle,
  still,
  sliding,
  live,
  renaming,
  menu,
  onRename,
  onPick,
  onMenu,
}: {
  /** None while the server has not said which chats there are: bands without words. */
  entries: readonly HomeEntry[] | null
  layout: HomeLayout
  height: number
  colours: HomeColours
  cell: number
  /** The titles' font. */
  family: string
  /** The first pictures of a window are drawn once the page itself is there. */
  idle: boolean
  /** The page is out of sight: nothing is drawn ahead. */
  still: boolean
  /** The page's size is changing right now (Light.tsx). */
  sliding: boolean
  /** Light may run along the band of a chat that works. */
  live: boolean
  renaming: string | null
  /** The chat whose menu is open. */
  menu: string | null
  onRename: (id: string, title: string | null, byKey: boolean) => void
  onPick: (entry: HomeEntry, title: HTMLElement, another: boolean) => void
  onMenu: (
    entry: Extract<HomeEntry, { kind: 'chat' }>,
    button: HTMLElement,
    point: { x: number; y: number } | null,
  ) => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  // The lit pictures wait for the first sign that somebody is about to use the page.
  const [warm, setWarm] = useState(false)
  const foot = height + BELOW
  const ink = INK[isDark(colours.ground) ? 'dark' : 'light']
  const chats = !!entries?.some((one) => one.kind === 'chat')

  const pictureFor = (band: HomeBand, tone: Tone, lit = false): PaintBand => ({
    inner: band.inner,
    outer: band.outer,
    innerX: band.innerX,
    outerX: band.outerX,
    peak: Math.min(STEPS, peakOf(band.index, entries?.[band.index], tone) + (lit ? 1.2 : 0)),
    steps: bandSteps(colours, band.index, tone, lit),
    below: foot - layout.cy,
    cell,
  })

  const placed: Placed[] = (entries ?? []).slice(0, layout.bands.length).map((entry, i) => {
    const band = layout.bands[i]!
    const title = measureTitle(entry.title, family)
    const sign = entry.kind === 'start' ? 0.8 : 0
    const fit = fitTitle(band, { ...title, width: title.width + sign })
    // Its line of its own is for what was said: without that, its words stand closer together.
    if (fit.say && (entry.kind === 'start' || !lineOf(entry))) fit.say = false
    return { entry, band, fit, tone: toneOf(entry, chats, i === 0), side: sign ? 0.03 : title.side }
  })

  /* A chat that takes another band goes there, and when the chat box needs the room the bands move
     up together: the drawing as one piece, the words each from where they were. */
  const was = useRef<{
    layout: HomeLayout
    height: number
    places: Map<string, { slot: number; size: number }>
  }>(null)
  useLayoutEffect(() => {
    const before = was.current
    was.current = {
      layout,
      height,
      places: new Map(
        placed.map(({ entry, band, fit }) => [entry.id, { slot: band.index, size: fit.size }]),
      ),
    }
    const root = stage.current
    if (!root?.animate || !before) return
    // Another size of window is no movement: everything is simply where it belongs.
    const same =
      before.height === height && before.layout.cx === layout.cx && before.layout.gap === layout.gap
    if (!same || still || reducedMotion()) return
    const grew = before.layout.cy !== layout.cy
    const timing = { duration: grew ? 320 : 560, easing: GLIDE }
    const moves: Animation[] = []
    if (grew && layout.bands.length)
      root
        .querySelector('.f-home__sky')!
        .animate(
          [
            { transform: `scaleY(${spanOf(before.layout) / spanOf(layout)})` },
            { transform: 'none' },
          ],
          timing,
        )
    for (const { entry, band, fit } of placed) {
      const from = before.places.get(entry.id)
      const old = from && before.layout.bands[from.slot]
      const words = wordsOf(root, band.index)
      if (!words) continue
      if (!old) {
        words.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, easing: 'ease-out' })
        continue
      }
      const y = old.top + old.height / 2 - (band.top + band.height / 2)
      const scale = from.size / fit.size
      if (Math.abs(y) < 1 && Math.abs(scale - 1) < 0.01) continue
      moves.push(
        words.animate(
          [{ transform: `translateY(${y}px) scale(${scale})` }, { transform: 'none' }],
          timing,
        ),
      )
    }
    if (!moves.length) return
    // While they move, no band cuts off the words that cross it.
    root.dataset['moving'] = ''
    void Promise.allSettled(moves.map((one) => one.finished)).then(() => {
      if (moves.every((one) => one.playState !== 'running')) delete root.dataset['moving']
    })
  })

  return (
    <div
      ref={stage}
      className="f-home__stage"
      style={{ height: foot, '--f-small': ink.small, '--f-loud': ink.loud } as CSSProperties}
      onPointerEnter={() => setWarm(true)}
      onFocus={() => setWarm(true)}
    >
      <div
        className="f-home__sky"
        style={
          {
            '--f-bend': `${layout.cx}px ${layout.cy}px`,
            transformOrigin: `0 ${layout.gap}px`,
          } as CSSProperties
        }
        aria-hidden
      >
        {layout.bands.map((band) => {
          const tone = toneOf(entries?.[band.index], chats, band.index === 0)
          const picture = pictureFor(band, tone)
          // Each band reaches a pixel under the next one in, so no ground shows between them.
          const under = band.index
            ? { ...band, inner: band.inner - 1, innerX: band.innerX - 1 }
            : band
          return (
            <div
              key={band.index}
              className="f-home__shape"
              data-tone={tone}
              style={{
                zIndex: layout.bands.length - band.index,
                clipPath: `path("${bandPath(layout, under, foot)}")`,
                background: css(picture.steps[0]!),
              }}
            >
              <Light
                band={picture}
                layout={layout}
                idle={idle}
                sliding={sliding}
                runs={tone === 'running'}
                live={live}
              />
            </div>
          )
        })}
      </div>
      <ul className="f-home__list" aria-busy={!entries || undefined} onKeyDown={onListKey}>
        {placed.map(({ entry, band, fit, tone, side }) => {
          const chat = entry.kind === 'chat' ? entry : null
          const naming = entry.id === renaming
          const line = lineOf(entry)
          const lineHeight = Math.round(fit.size * TITLE_LINE)
          const type: CSSProperties = {
            fontSize: fit.size,
            lineHeight: `${lineHeight}px`,
            letterSpacing: `${trackingOf(fit.size).toFixed(4)}em`,
          }
          // A line ends above the foot of its longest letters, and a title's box cuts at its edge.
          const feet = Math.round(fit.size * 0.12)
          // Less the pixel by which the small line's own letters stand in.
          const out = -Math.max(0, Math.round(side * fit.size - 1))
          // Capitals begin a good deal below their line's top, the small line ends close to its
          // own: the block goes up by the difference, so it looks to be in the middle.
          const lift = Math.max(0, Math.round(fit.size * 0.15 - 3))
          const words = wordsHeight(fit.size, band.meta, fit.lines, fit.say)
          const lit = warm && !still ? pictureFor(band, tone, true) : null
          return (
            <li key={entry.id}>
              <button
                type="button"
                className="f-home__chat"
                data-home-item=""
                data-chat={chat?.id}
                data-slot={band.index}
                data-nearest={band.index === 0 || undefined}
                data-reason={chat?.reason}
                data-away={chat?.away || undefined}
                data-menu={(menu !== null && menu === chat?.id) || undefined}
                data-naming={naming || undefined}
                aria-label={nameOf(entry)}
                aria-description={line}
                style={
                  {
                    clipPath: `path("${bandPath(layout, band, foot)}")`,
                    '--f-rest': ink.title[band.index],
                  } as CSSProperties
                }
                onClick={(e) =>
                  onPick(
                    entry,
                    e.currentTarget.querySelector<HTMLElement>('.f-home__title')!,
                    e.ctrlKey || e.metaKey,
                  )
                }
                onMouseDown={(e) => {
                  // The middle button opens another tab, not the page's scroll.
                  if (e.button === 1) e.preventDefault()
                }}
                onAuxClick={(e) => {
                  if (e.button !== 1) return
                  e.preventDefault()
                  onPick(entry, e.currentTarget.querySelector<HTMLElement>('.f-home__title')!, true)
                }}
                onContextMenu={(e) => {
                  if (!chat) return
                  e.preventDefault()
                  onMenu(
                    chat,
                    e.currentTarget,
                    e.button === 2 ? { x: e.clientX, y: e.clientY } : null,
                  )
                }}
              >
                {lit && (
                  <span
                    className="f-home__lit"
                    style={{ background: css(lit.steps[0]!) }}
                    aria-hidden
                  >
                    <Light
                      band={lit}
                      layout={layout}
                      idle
                      sliding={sliding}
                      runs={tone === 'running'}
                      live={live}
                    />
                  </span>
                )}
                <span
                  className="f-home__bar"
                  style={{ top: band.top, height: band.height }}
                  aria-hidden
                />
                <span
                  className="f-home__words yl-tipped"
                  style={{
                    left: layout.gap,
                    top: band.top,
                    width: band.column,
                    height: band.height,
                    paddingBottom: 2 * lift,
                    fontSize: band.meta,
                  }}
                >
                  <span
                    className="f-home__title"
                    data-lines={fit.lines}
                    data-cut={fit.cut || undefined}
                    style={{
                      ...type,
                      marginLeft: out,
                      paddingBottom: feet,
                      marginBottom: metaGap(fit.size) - feet,
                    }}
                  >
                    {entry.kind === 'start' && <StartMark id={entry.id} />}
                    {entry.title}
                  </span>
                  {fit.say && (
                    <span
                      className="f-home__say"
                      style={{ fontSize: sayFor(band.meta), maxWidth: layout.box }}
                    >
                      {chat && <Mark reason={chat.reason} />}
                      <span className="f-home__line">
                        <Said entry={entry} />
                      </span>
                    </span>
                  )}
                  {/* The small lines are as wide as the box: small letters do not run into the light. */}
                  <span className="f-home__meta" style={{ maxWidth: layout.box }}>
                    {chat && !fit.say && <Mark reason={chat.reason} />}
                    {chat?.chat.folder && (
                      <span className="f-home__folder">{chat.chat.folder}</span>
                    )}
                    {chat && <span>{chat.age}</span>}
                    {line && !fit.say && (
                      <span className="f-home__line">
                        <Said entry={entry} />
                      </span>
                    )}
                  </span>
                  {fit.cut && <Tip label={entry.title} above wide />}
                </span>
              </button>
              {naming && (
                <Rename
                  title={entry.title}
                  style={{
                    ...type,
                    // Around the title, which stays where it was.
                    paddingBlock: FIELD_OVER,
                    left: layout.gap - FIELD,
                    top: band.top + (band.height - words) / 2 - lift - FIELD_OVER,
                    width: Math.min(band.column, layout.box) + 2 * FIELD,
                    paddingInline: `${FIELD + out}px ${FIELD}px`,
                  }}
                  onDone={(title, byKey) => onRename(entry.id, title, byKey)}
                />
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

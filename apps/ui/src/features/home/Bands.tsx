import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { reducedMotion } from '../../pages/motion'
import { Tip } from '../../Tip'
import type { HomeEntry } from './data'
import { lineOf, Mark, nameOf } from './entry'
import { onListKey } from './keys'
import {
  bandPath,
  fitTitle,
  metaGap,
  wordsHeight,
  TITLE_LINE,
  type HomeBand,
  type HomeLayout,
  type TitleFit,
} from './layout'
import { Light } from './Light'
import { wantsYou, type Reason } from './order'
import type { PaintBand } from './paint'
import { bandSteps, css, INK, isDark, LIT, RAISED, REST, STEPS, type HomeColours } from './palette'
import { Rename } from './Rename'
import { measureTitle } from './words'

/** How far a band is drawn below the page's edge: the drawing rises when the chat box grows. */
export const BELOW = 280
/** The most light each band gets, from the one at the chat box outwards. */
const PEAKS = [7.4, 8.8, 8.6, 8, 7.4] as const
const GLIDE = 'cubic-bezier(0.25, 1, 0.5, 1)'

/** A band's flat step and its brightest: the nearest is raised, and so is one that wants you. */
function toneOf(index: number, reason: Reason | null): { base: number; peak: number } {
  const loud = reason !== null && wantsYou(reason)
  const base = index === 0 ? (loud ? LIT - 1 : RAISED) : loud ? RAISED : REST
  return { base, peak: PEAKS[index] ?? REST }
}

/** A band under the pointer or with the focus: a step up all over. */
const lit = ({ base, peak }: { base: number; peak: number }) => ({
  base: base + 1,
  peak: Math.min(STEPS, peak + 1.2),
})

interface Placed {
  entry: HomeEntry
  band: HomeBand
  fit: TitleFit
  /** The title does not fit even so: it ends in an ellipsis and its hint says all of it. */
  cut: boolean
}

export function Bands({
  entries,
  layout,
  height,
  rise,
  colours,
  cell,
  family,
  idle,
  still,
  renaming,
  onRename,
  onPick,
  onMenu,
}: {
  /** None while the server has not said which chats there are: bands without words. */
  entries: readonly HomeEntry[] | null
  layout: HomeLayout
  height: number
  rise: number
  colours: HomeColours
  cell: number
  family: string
  /** The first pictures of a window are drawn once the page itself is there. */
  idle: boolean
  /** The page is out of sight: nothing is drawn ahead. */
  still: boolean
  renaming: string | null
  onRename: (id: string, title: string | null) => void
  onPick: (entry: HomeEntry, title: HTMLElement, another: boolean) => void
  onMenu: (
    entry: Extract<HomeEntry, { kind: 'chat' }>,
    button: HTMLElement,
    point: { x: number; y: number } | null,
  ) => void
}) {
  const list = useRef<HTMLUListElement>(null)
  // The lit pictures wait for the first sign that somebody is about to use the page.
  const [warm, setWarm] = useState(false)
  const foot = height + BELOW
  const steps = layout.bands.map((band) => bandSteps(colours, band.index))
  const ink = INK[isDark(colours.ground) ? 'dark' : 'light']

  const pictureFor = (band: HomeBand, tone: { base: number; peak: number }): PaintBand => ({
    inner: band.inner,
    outer: band.outer,
    ...tone,
    steps: steps[band.index]!,
    below: foot - layout.cy,
    cell,
  })

  const placed: Placed[] = (entries ?? []).slice(0, layout.bands.length).map((entry, i) => {
    const band = layout.bands[i]!
    const { width, word } = measureTitle(entry.title, family)
    const fit = fitTitle(layout, band, width, word)
    return { entry, band, fit, cut: width * fit.size > layout.column * (fit.lines - 0.02) }
  })

  /* A chat that takes another band goes there: its words glide from where they were. */
  const was = useRef<{ layout: HomeLayout; places: Map<string, { slot: number; size: number }> }>(
    null,
  )
  useLayoutEffect(() => {
    const before = was.current
    was.current = {
      layout,
      places: new Map(
        placed.map(({ entry, band, fit }) => [entry.id, { slot: band.index, size: fit.size }]),
      ),
    }
    const root = list.current
    if (!root?.animate || !before || before.layout !== layout) return
    if (still || reducedMotion()) return
    const moves: Animation[] = []
    for (const { entry, band, fit } of placed) {
      const from = before.places.get(entry.id)
      if (from?.slot === band.index) continue
      const words = root.querySelector<HTMLElement>(`[data-slot="${band.index}"] > .f-home__words`)
      if (!words) continue
      if (!from) {
        words.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, easing: 'ease-out' })
        continue
      }
      const old = layout.bands[from.slot]!
      const y = old.top + old.height / 2 - (band.top + band.height / 2)
      moves.push(
        words.animate(
          [
            { transform: `translateY(${y}px) scale(${from.size / fit.size})` },
            { transform: 'none' },
          ],
          { duration: 560, easing: GLIDE },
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
      className="f-home__stage"
      style={
        {
          height: foot,
          translate: rise ? `0 ${-rise}px` : undefined,
          '--f-small': ink.small,
        } as CSSProperties
      }
      onPointerEnter={() => setWarm(true)}
      onFocus={() => setWarm(true)}
    >
      <div
        className="f-home__sky"
        style={{ transformOrigin: `${layout.cx}px ${layout.cy}px` }}
        aria-hidden
      >
        {layout.bands.map((band) => {
          const entry = entries?.[band.index]
          const tone = toneOf(band.index, entry?.kind === 'chat' ? entry.reason : null)
          // Each band reaches a pixel under the next one in, so no ground shows between them.
          const under = band.index ? { ...band, inner: band.inner - 1 } : band
          return (
            <div
              key={band.index}
              className="f-home__shape"
              style={{
                zIndex: layout.bands.length - band.index,
                clipPath: `path("${bandPath(layout, under, foot)}")`,
                background: css(steps[band.index]![tone.base]!),
              }}
            >
              <Light band={pictureFor(band, tone)} layout={layout} idle={idle} />
            </div>
          )
        })}
      </div>
      <ul
        ref={list}
        className="f-home__list"
        aria-busy={!entries || undefined}
        onKeyDown={(e) => onListKey(e, 1)}
      >
        {placed.map(({ entry, band, fit, cut }) => {
          const reason = entry.kind === 'chat' ? entry.reason : null
          const tone = lit(toneOf(band.index, reason))
          const line = lineOf(entry)
          const words = wordsHeight(fit.size, band.meta, fit.lines)
          // What has left the page's top is out of reach too.
          const off = rise > 0 && band.top + (band.height - words) / 2 - rise < 6
          const naming = entry.id === renaming
          const spare = Math.round(fit.size * 0.1)
          const place: CSSProperties = {
            left: layout.gap,
            top: band.top,
            width: layout.column,
            height: band.height,
          }
          const type: CSSProperties = {
            fontSize: fit.size,
            lineHeight: `${Math.round(fit.size * TITLE_LINE)}px`,
          }
          return (
            <li key={entry.id}>
              <button
                type="button"
                className="f-home__chat"
                data-home-item=""
                data-chat={entry.kind === 'chat' ? entry.id : undefined}
                data-slot={band.index}
                data-nearest={band.index === 0 || undefined}
                data-reason={reason ?? undefined}
                data-cut={off || undefined}
                tabIndex={off ? -1 : undefined}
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
                  if (entry.kind !== 'chat') return
                  e.preventDefault()
                  onMenu(
                    entry,
                    e.currentTarget,
                    e.button === 2 ? { x: e.clientX, y: e.clientY } : null,
                  )
                }}
              >
                {warm && !still && (
                  <span
                    className="f-home__lit"
                    style={{ background: css(steps[band.index]![tone.base]!) }}
                    aria-hidden
                  >
                    <Light band={pictureFor(band, tone)} layout={layout} idle />
                  </span>
                )}
                <span
                  className="f-home__words yl-tipped"
                  style={{ ...place, gap: metaGap(fit.size) }}
                >
                  <span
                    className="f-home__title"
                    data-lines={fit.lines}
                    data-naming={naming || undefined}
                    style={type}
                  >
                    {entry.title}
                  </span>
                  <span className="f-home__meta" style={{ fontSize: band.meta }}>
                    {entry.kind === 'chat' && (
                      <>
                        <span>{entry.age}</span>
                        {entry.chat.folder && (
                          <span className="f-home__folder">{entry.chat.folder}</span>
                        )}
                        <Mark reason={entry.reason} agent={entry.chat.agent} />
                      </>
                    )}
                    {line && <span className="f-home__line">{line}</span>}
                  </span>
                  {cut && <Tip label={entry.title} above wide />}
                </span>
              </button>
              {naming && (
                <Rename
                  title={entry.title}
                  style={{
                    ...type,
                    // A field cuts what hangs below its line: it is a little higher both ways.
                    lineHeight: `${Math.round(fit.size * TITLE_LINE) + 2 * spare}px`,
                    left: layout.gap,
                    top: band.top + (band.height - words) / 2 - spare,
                    width: layout.column,
                  }}
                  onDone={(title) => onRename(entry.id, title)}
                />
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

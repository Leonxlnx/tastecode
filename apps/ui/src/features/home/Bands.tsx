import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { reducedMotion } from '../../pages/motion'
import { Tip } from '../../Tip'
import { ACT, ACTS_GAP, Answer, OpenIt } from './Answer'
import type { HomeEntry } from './data'
import {
  AskLine,
  askOf,
  askWidth,
  factsWidth,
  lineOf,
  markWidth,
  nameOf,
  Said,
  SmallLine,
} from './entry'
import { onListKey } from './keys'
import {
  AIRY,
  ASK_LINE,
  bandPath,
  fitAsk,
  fitSaying,
  fitTitle,
  META_LINE,
  metaGap,
  ringPath,
  trackingOf,
  wordsHeight,
  TITLE_LINE,
  type AskFit,
  type HomeBand,
  type HomeLayout,
  type TitleFit,
} from './layout'
import { Light } from './Light'
import { wantsYou } from './order'
import type { PaintBand } from './paint'
import {
  bandSteps,
  inkOn,
  isTurned,
  levelPart,
  STEPS,
  type HomeColours,
  type Tone,
} from './palette'
import { pointAt } from './point'
import { Rename } from './Rename'
import { measureTitle, titleCut, widthOf, type Face } from './words'

/** How far a band is drawn below the page's edge: its foot is never seen, also as it opens. */
export const BELOW = 96
/** The most light each band gets, from the one at the chat box outwards. */
const PEAKS = [12.6, 13.9, 13.6, 13, 12.3] as const
const GLIDE = 'cubic-bezier(0.25, 1, 0.5, 1)'
/** The outline of the focus, this far inside its band. */
const RING = 5
/** Less of a band than this over the page's top edge, and its words have gone out over it. */
const TOP = 10

/** What a band's colour says of what is on it (palette.ts). */
export function toneOf(entry: HomeEntry | undefined, chats: boolean, first = false): Tone {
  if (!entry) return 'rest'
  // Ways to begin have the colours to themselves on a first start, and stand back beside chats.
  if (entry.kind === 'start') return chats ? 'start' : first ? 'news' : 'rest'
  // One of another day stands back too, but where it is the first of them.
  if (entry.reason === 'latest') return entry.old && !first ? 'old' : 'rest'
  return entry.reason === 'failed' ? 'news' : entry.reason
}

function peakOf(index: number, entry: HomeEntry | undefined, tone: Tone): number {
  const peak = PEAKS[index] ?? 12.3
  return tone === 'start' || tone === 'old' || (entry?.kind === 'chat' && entry.away)
    ? peak * 0.82
    : peak
}

/** The size a first title has when its chat only is there. */
const CALM = 0.76

/**
 * How much of its band's title size a title has: what has news is larger than what is only there,
 * so the first band says with its size whether there is something for you, before a word is read. A
 * chat that waits says it with its colour, and shares its band between its name and what it asks
 * (layout.ts, fitAsk); one on too low a band for that has a large name.
 */
export function shareOf(index: number, entry: HomeEntry, chats: boolean): number {
  if (index > 1) return 1
  if (entry.kind === 'start') return index ? 0.75 : 1
  if (entry.reason === 'waiting') return 1
  const wants = wantsYou(entry.reason)
  return index ? (wants ? 1 : 0.88) : wants ? 0.88 : chats ? CALM : 1
}

/** Room for the buttons of a chat that waits, beside its small print. */
const actsRoom = (acts: number) => acts * ACT + (acts - 1) * ACTS_GAP + 24

export interface Answering {
  /** The buttons it has: Allow and Deny, or Open. */
  acts: 1 | 2
  /** The words before the command are left out: where there is little room it goes first. */
  brief: boolean
}

/** How a chat that waits is answered on a line of `width`: right there if all it asks for is seen,
    else in the chat. */
export function answering(
  { chat }: Extract<HomeEntry, { kind: 'chat' }>,
  face: Face,
  width: number,
): Answering {
  const sees = (acts: 1 | 2, brief: boolean) =>
    askWidth(chat, face, brief) <= width - actsRoom(acts)
  if (chat.ask !== 'approval') return { acts: 1, brief: false }
  if (chat.request) for (const brief of [false, true]) if (sees(2, brief)) return { acts: 2, brief }
  return { acts: 1, brief: !sees(1, false) }
}

/** A chat that waits on a band high enough for its name, who asks, what it asks and the answers, one
    under the other: how high they are together, how large what it asks is, and the rest of it. */
interface Asking extends Pick<AskFit, 'height' | 'above' | 'over' | 'act'> {
  size: number
}

/** What it asks is as large as its band has room for, and smaller if only then all of it is seen. */
function askingOn(
  entry: Extract<HomeEntry, { kind: 'chat' }>,
  band: HomeBand,
  width: number,
  family: string,
): { title: number; asking: Asking; acts: 1 | 2 } | null {
  const fit = lineOf(entry) ? fitAsk(band) : null
  if (!fit) return null
  const { chat } = entry
  const all = (size: number) =>
    askOf(chat) ? askWidth(chat, { family, size }) : widthOf(lineOf(entry)!, { family, size })
  let size = fit.ask
  while (size > band.meta && all(size) > width) size--
  const seen = all(size) <= width
  return {
    title: fit.title,
    asking: {
      ...fit,
      size: seen ? size : Math.round((fit.ask + band.meta) / 2),
    },
    acts: chat.request && seen ? 2 : 1,
  }
}

interface Placed {
  entry: HomeEntry
  band: HomeBand
  tone: Tone
  fit: TitleFit
  /** How high its words are together. */
  words: number
  /** What it asks has the middle of the band. */
  asking: Asking | null
  /** Its title, or as much of it as its lines hold. */
  shown: string
  /** The first letter's own space on its left, in px. */
  side: number
  /** How it is answered, if it waits. */
  answer: Answering | null
  /** Its band has gone up over the page's top edge, and its words with it. */
  gone: boolean
}

const wordsOf = (root: HTMLElement, index: number) =>
  root.querySelector<HTMLElement>(`[data-slot="${index}"] > .f-home__words`)
const titleOf = (root: HTMLElement | null, { index }: HomeBand) =>
  root?.querySelector<HTMLElement>(`[data-slot="${index}"] .f-home__title`) ?? null

export function Bands({
  entries,
  layout,
  lift,
  height,
  colours,
  cell,
  open,
  family,
  idle,
  still,
  sliding,
  live,
  renaming,
  typed,
  menu,
  onRename,
  onPick,
  onMenu,
}: {
  /** None while the server has not said which chats there are: bands without words. */
  entries: readonly HomeEntry[] | null
  layout: HomeLayout
  /** How far the bands have gone up, to make room for a chat box that grew. */
  lift: number
  height: number
  colours: HomeColours
  cell: number
  /** A wallpaper leads on the page: the bands end where they turn, and come apart into it. */
  open: boolean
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
  /** What its field says now. */
  typed: { current: string | null }
  /** The chat whose menu is open. */
  menu: string | null
  onRename: (id: string, title: string | null, byKey: boolean) => void
  onPick: (entry: HomeEntry, title: HTMLElement | null, another: boolean) => void
  onMenu: (
    entry: Extract<HomeEntry, { kind: 'chat' }>,
    button: HTMLElement,
    point: { x: number; y: number } | null,
  ) => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  // The lit pictures wait for the first sign that somebody is about to use the page.
  const [warm, setWarm] = useState(false)
  // Bands that go up need more of their way down: in large pieces, so they are seldom drawn again.
  const foot = height + BELOW + Math.ceil(lift / 396) * 396
  const chats = !!entries?.some((one) => one.kind === 'chat')
  const { box } = layout

  const pictureFor = (band: HomeBand, tone: Tone, lit = false): PaintBand => ({
    inner: band.inner,
    outer: band.outer,
    peak: Math.min(STEPS, peakOf(band.index, entries?.[band.index], tone) + (lit ? 1.9 : 0)),
    steps: bandSteps(colours, band.index, tone, lit),
    below: foot - layout.cy,
    cell,
    open,
  })
  const flat = (picture: PaintBand): CSSProperties => ({
    background: levelPart(picture.steps[0]!, layout.cx, open),
  })

  const listed = (entries ?? []).slice(0, layout.bands.length)
  // Project and time stand in the same two columns on every band.
  const small: Face = { family, size: layout.bands[0]?.meta ?? 0 }
  const facts = Math.ceil(Math.max(0, ...listed.map((entry) => factsWidth(entry, small))))
  const placed: Placed[] = listed.map((entry, i) => {
    const slot = layout.bands[i]!
    const waits = entry.kind === 'chat' && entry.reason === 'waiting'
    const print = Math.min(slot.column, box)
    const asks = waits ? askingOn(entry, slot, print, family) : null
    const line = lineOf(entry)
    const long =
      entry.kind === 'chat' &&
      !!line &&
      markWidth(entry.reason, small) + widthOf(line, small) > print - facts
    const band = {
      ...slot,
      title: asks ? asks.title : Math.round(slot.title * shareOf(i, entry, chats)),
      say: slot.say && long && !waits,
    }
    const title = measureTitle(entry.title, family)
    // One that has news keeps both its lines, also where its name has to be smaller for them.
    const near = i ? band.title : Math.round(slot.title * CALM)
    const fit = asks
      ? fitTitle({ ...band, height: 0 }, title)
      : band.say && entry.kind === 'chat' && wantsYou(entry.reason)
        ? fitSaying(band, title, near, AIRY)
        : fitTitle(band, title)
    const words = asks ? asks.asking.height : wordsHeight(fit.size, band.meta, fit.lines, fit.say)
    return {
      entry,
      band,
      fit,
      words,
      asking: asks && asks.asking,
      shown: fit.cut ? titleCut(entry.title, fit, band.column, family) : entry.title,
      answer: asks
        ? { acts: asks.acts, brief: false }
        : waits
          ? answering(entry, small, print - markWidth(entry.reason, small))
          : null,
      tone: toneOf(entry, chats, i === 0),
      side: title.side,
      gone: band.top - lift + (band.height - words) / 2 < TOP,
    }
  })

  /* A chat that takes another band goes there: its words from where they were. When there are more
     or fewer bands than before, all of them open again from the bend. */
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
      before.height === height && before.layout.box === layout.box && before.layout.cy === layout.cy
    if (!same || still || reducedMotion()) return
    const timing = { duration: 560, easing: GLIDE }
    const [old, now] = [before.layout.bands.length, layout.bands.length]
    if (old && now && old !== now)
      root
        .querySelector('.f-home__sky')!
        .animate([{ scale: 0.97, opacity: 0.4 }, { scale: 1 }], { ...timing, duration: 420 })
    const moves: Animation[] = []
    for (const { entry, band, fit } of placed) {
      const from = before.places.get(entry.id)
      const slot = from && before.layout.bands[from.slot]
      const words = wordsOf(root, band.index)
      if (!words) continue
      if (!slot) {
        words.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, easing: 'ease-out' })
        continue
      }
      const y = slot.top + slot.height / 2 - (band.top + band.height / 2)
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
      data-open={open || undefined}
      style={
        {
          height: foot,
          transform: lift ? `translateY(${-lift}px)` : undefined,
          '--f-bend': `${layout.cx}px ${layout.cy}px`,
          '--f-level': `${layout.cx}px`,
        } as CSSProperties
      }
      onPointerEnter={() => setWarm(true)}
      onFocus={() => setWarm(true)}
    >
      <div className="f-home__sky" aria-hidden>
        {open && layout.bands.length > 0 && (
          <div
            className="f-home__veil"
            style={
              {
                top: layout.bands.at(-1)!.top,
                '--f-ground': colours.ground.join(' '),
                '--f-high': `${layout.bands.at(-1)!.outer}px`,
              } as CSSProperties
            }
          />
        )}
        {layout.bands.map((band) => {
          const entry = entries?.[band.index]
          const tone = toneOf(entry, chats, band.index === 0)
          const picture = pictureFor(band, tone)
          // Each band reaches a pixel under the next one in, so no ground shows between them.
          const under = band.index ? { ...band, inner: band.inner - 1 } : band
          return (
            <div
              key={band.index}
              className="f-home__shape"
              data-tone={tone}
              data-turned={isTurned(colours, band.index, tone) || undefined}
              data-active={(entry && (entry.id === menu || entry.id === renaming)) || undefined}
              style={{
                zIndex: layout.bands.length - band.index,
                clipPath: `path("${bandPath(layout, under, foot)}")`,
                ...flat(picture),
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
        {placed.map((one) => {
          const { entry, band, fit, shown, tone, side, answer, asking, words, gone } = one
          const chat = entry.kind === 'chat' ? entry : null
          const naming = entry.id === renaming
          const line = lineOf(entry)
          const { acts = 0, brief = false } = answer ?? {}
          const ink = inkOn(colours, band.index, tone)
          const lineHeight = Math.round(fit.size * TITLE_LINE)
          const second = lineHeight * (fit.lines - 1)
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
          const up = Math.max(0, Math.round(fit.size * 0.15 - 3))
          const top = band.top + (band.height - words) / 2 - up
          // The buttons stand under what is asked; on a low band at the end of its line, where the
          // chat box ends.
          const actsAt = {
            left: layout.gap,
            top: top + words - (asking ? asking.act : (band.meta * META_LINE) / 2),
            width: box,
            ...(asking && { '--f-act': `${asking.act}px` }),
          } as CSSProperties
          const print = Math.min(band.column, box)
          const beside = acts ? actsRoom(acts) : 0
          const lit = warm && !still && !gone ? pictureFor(band, tone, true) : null
          return (
            <li
              key={entry.id}
              inert={gone}
              onPointerEnter={() => pointAt(chat?.id)}
              onPointerLeave={() => pointAt(undefined)}
              data-gone={gone || undefined}
              data-turned={isTurned(colours, band.index, tone) || undefined}
              style={
                {
                  '--f-ink': ink.ink.join(' '),
                  '--f-on-ink': ink.on.join(' '),
                  '--f-rest': ink.title,
                  '--f-small': ink.small,
                  '--f-loud': ink.loud,
                } as CSSProperties
              }
            >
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
                style={{ clipPath: `path("${bandPath(layout, band, foot)}")` }}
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
                  <span className="f-home__lit" style={flat(lit)} aria-hidden>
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
                <svg className="f-home__ring" aria-hidden>
                  <path d={ringPath(layout, band, foot, RING)} />
                </svg>
                <span
                  className="f-home__words yl-tipped"
                  style={{
                    left: layout.gap,
                    top: band.top,
                    width: band.column,
                    height: band.height,
                    paddingBottom: 2 * up,
                    fontSize: band.meta,
                  }}
                >
                  <span
                    className="f-home__title"
                    data-lines={fit.lines}
                    data-cut={fit.cut ? (shown === entry.title ? 'letters' : 'words') : undefined}
                    style={{
                      ...type,
                      marginLeft: out,
                      paddingBottom: feet,
                      marginBottom: metaGap(fit.size) - feet,
                    }}
                  >
                    {shown}
                  </span>
                  {/* The small print is as wide as the box: small letters do not run into the light. */}
                  {asking && chat ? (
                    <>
                      <span className="f-home__meta" data-asks="" style={{ maxWidth: print }}>
                        <AskLine entry={chat} />
                      </span>
                      <span
                        className="f-home__ask"
                        style={{
                          maxWidth: print,
                          height: ASK_LINE * asking.size,
                          marginTop: asking.above,
                          // The answers have their room under it.
                          marginBottom: asking.over + asking.act,
                          fontSize: asking.size,
                        }}
                      >
                        <Said entry={entry} room={{ width: print, family, size: asking.size }} />
                      </span>
                    </>
                  ) : (
                    <span
                      className="f-home__meta"
                      data-lines={fit.say ? 2 : 1}
                      style={{ width: print - beside }}
                    >
                      <SmallLine
                        entry={entry}
                        lines={fit.say ? 2 : 1}
                        brief={brief}
                        // Beside the buttons there is room for one thing: what is asked.
                        facts={acts ? 0 : facts}
                        room={{ width: print - beside, family, size: band.meta }}
                      />
                    </span>
                  )}
                  {fit.cut && <Tip label={entry.title} above wide />}
                </span>
                {acts === 1 && <OpenIt under={!!asking} style={actsAt} />}
              </button>
              {acts === 2 && !naming && (
                <Answer
                  key={chat!.chat.request}
                  chat={entry.id}
                  ask={chat!.chat.request!}
                  {...(asking && {
                    onOpen: (another: boolean) =>
                      onPick(entry, titleOf(stage.current, band), another),
                  })}
                  style={actsAt}
                />
              )}
              {naming && (
                <Rename
                  title={entry.title}
                  type={type}
                  meta={band.meta}
                  typed={typed}
                  style={
                    {
                      // Right around the title, which stays where it was; as wide as the chat box. A
                      // name on two lines is changed on one, in the middle of them.
                      left: layout.gap,
                      width: layout.box,
                      top: top + second / 2 - Math.round(lineHeight * 0.1),
                      height: Math.round(lineHeight * 1.2),
                      // What the keys do is said level with the small print.
                      '--f-keys': `${second / 2 + metaGap(fit.size) - Math.round(lineHeight * 0.1)}px`,
                    } as CSSProperties
                  }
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

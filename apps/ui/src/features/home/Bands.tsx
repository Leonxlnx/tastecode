import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { reducedMotion } from '../../pages/motion'
import { Tip } from '../../Tip'
import { ACT, ACTS_GAP, Answer, OpenIt } from './Answer'
import type { HomeEntry } from './data'
import { lineOf, nameOf, Said, SmallLine, StartMark } from './entry'
import { onListKey } from './keys'
import {
  AIRY,
  bandPath,
  fitSaying,
  fitTitle,
  META_LINE,
  metaGap,
  ringPath,
  SAY_GAP,
  trackingOf,
  wordsHeight,
  TITLE_LINE,
  type HomeBand,
  type HomeLayout,
  type TitleFit,
} from './layout'
import { Light } from './Light'
import { wantsYou } from './order'
import type { PaintBand } from './paint'
import {
  bandSteps,
  css,
  inkOf,
  inkSharesOf,
  rampOf,
  STEPS,
  type HomeColours,
  type Tone,
} from './palette'
import { Rename } from './Rename'
import { ASK_WORDS, measureTitle, REASON_WORDS, titleCut } from './words'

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
  if (entry.reason === 'latest') return 'rest'
  return entry.reason === 'failed' ? 'news' : entry.reason
}

function peakOf(index: number, entry: HomeEntry | undefined, tone: Tone): number {
  const peak = PEAKS[index] ?? 12.3
  if (tone === 'waiting') return peak + 1.6
  return tone === 'start' || (entry?.kind === 'chat' && entry.away) ? peak * 0.82 : peak
}

/** The size a first title has when its chat only is there. */
const CALM = 0.76

/**
 * How much of its band's title size a title has. What waits for you is the largest thing on the
 * page, what has news comes next, and what is only there stands back: the first band says with its
 * size whether you are needed, before a word is read.
 */
export function shareOf(index: number, entry: HomeEntry, chats: boolean): number {
  if (index > 1) return 1
  if (entry.kind === 'start') return index ? 0.75 : 1
  if (entry.reason === 'waiting') return 1
  const wants = wantsYou(entry.reason)
  return index ? (wants ? 1 : 0.88) : wants ? 0.88 : chats ? CALM : 1
}

/** Room for the buttons of a chat that waits, at the end of its small print. */
const actsRoom = (acts: number) => acts * ACT + (acts - 1) * ACTS_GAP + 24

/** Whether all a chat asks for is seen: it is allowed right there only then. By the widths of the
    faces small print and commands are set in, a little generously. `brief`: without the words
    before the command. */
export function seesAll(
  entry: Extract<HomeEntry, { kind: 'chat' }>,
  { meta, say, room, brief }: { meta: number; say: boolean; room: number; brief: boolean },
): boolean {
  const { line = '', folder = '' } = entry.chat
  const letters = (text: string) => text.length * 0.56 * meta
  const facts = say
    ? 0
    : 30 +
      letters(REASON_WORDS[entry.reason]) +
      Math.min(14 * meta, letters(folder)) +
      4 * meta +
      36
  const before = brief ? 0 : letters(`${ASK_WORDS.approval} `)
  return facts + before + line.length * 0.6 * meta + 18 <= room
}

export interface Answering {
  /** The buttons it has: Allow and Deny, or Open. */
  acts: 1 | 2
  /** The words before the command are left out: where there is little room it goes first. */
  brief: boolean
}

/** How a chat that waits is answered on a line of `width`: right there if all it asks for is seen,
    else in the chat. */
export function answering(
  entry: Extract<HomeEntry, { kind: 'chat' }>,
  { meta, say, width }: { meta: number; say: boolean; width: number },
): Answering {
  const sees = (acts: 1 | 2, brief: boolean) =>
    seesAll(entry, { meta, say, room: width - actsRoom(acts), brief })
  if (entry.chat.ask !== 'approval') return { acts: 1, brief: false }
  if (entry.chat.request)
    for (const brief of [false, true]) if (sees(2, brief)) return { acts: 2, brief }
  return { acts: 1, brief: !sees(1, false) }
}

interface Placed {
  entry: HomeEntry
  band: HomeBand
  tone: Tone
  fit: TitleFit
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
  // Bands that go up need more of their way down: in large pieces, so they are seldom drawn again.
  const foot = height + BELOW + Math.ceil(lift / 396) * 396
  const ink = inkSharesOf(colours)
  const chats = !!entries?.some((one) => one.kind === 'chat')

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
    backgroundColor: open ? undefined : css(picture.steps[0]!),
    backgroundImage: rampOf(picture.steps[0]!, colours.ground, layout.cx, open),
  })

  const placed: Placed[] = (entries ?? []).slice(0, layout.bands.length).map((entry, i) => {
    const slot = layout.bands[i]!
    const band = { ...slot, title: Math.round(slot.title * shareOf(i, entry, chats)) }
    const title = measureTitle(entry.title, family)
    const sign = entry.kind === 'start' ? 1.02 : 0
    const letters = { ...title, width: title.width + sign }
    // A chat that wants you has a line of its own for its words also where the others do not: one
    // that waits wherever there is room, the others where there is some to spare. One without any
    // words has none: title and facts stand closer together.
    const speaks = entry.kind === 'chat' && !!lineOf(entry)
    const near = i ? band.title : Math.round(slot.title * CALM)
    const fit =
      speaks && wantsYou(entry.reason)
        ? fitSaying(band, letters, near, entry.reason === 'waiting' ? undefined : AIRY)
        : fitTitle(band, letters)
    if (!speaks) fit.say = false
    const answer =
      entry.kind === 'chat' && entry.reason === 'waiting'
        ? answering(entry, { meta: band.meta, say: fit.say, width: layout.box })
        : null
    return {
      entry,
      band,
      fit,
      shown:
        fit.cut && entry.kind === 'chat'
          ? titleCut(entry.title, fit, band.column, family)
          : entry.title,
      answer,
      tone: toneOf(entry, chats, i === 0),
      side: sign ? 0.03 : title.side,
      gone:
        band.top - lift + (band.height - wordsHeight(fit.size, band.meta, fit.lines, fit.say)) / 2 <
        TOP,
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
          '--f-ink': inkOf(colours).join(' '),
          '--f-small': ink.small,
          '--f-loud': ink.loud,
        } as CSSProperties
      }
      onPointerEnter={() => setWarm(true)}
      onFocus={() => setWarm(true)}
    >
      <div className="f-home__sky" aria-hidden>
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
        {placed.map(({ entry, band, fit, shown, tone, side, answer, gone }) => {
          const chat = entry.kind === 'chat' ? entry : null
          const naming = entry.id === renaming
          const line = lineOf(entry)
          const { acts = 0, brief = false } = answer ?? {}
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
          const words = wordsHeight(fit.size, band.meta, fit.lines, fit.say)
          const top = band.top + (band.height - words) / 2 - up
          // The buttons end where the chat box does, level with the small print.
          const small = band.meta * META_LINE * (fit.say ? 2 : 1) + (fit.say ? SAY_GAP : 0)
          const actsAt: CSSProperties = {
            left: layout.gap,
            top: top + words - small / 2,
            width: layout.box,
          }
          const room = {
            width: Math.min(band.column, layout.box) - (acts ? actsRoom(acts) : 0),
            family,
            size: band.meta,
          }
          const print: CSSProperties = { maxWidth: room.width }
          const lit = warm && !still && !gone ? pictureFor(band, tone, true) : null
          return (
            <li key={entry.id} inert={gone} data-gone={gone || undefined}>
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
                    {entry.kind === 'start' && <StartMark id={entry.id} />}
                    {shown}
                  </span>
                  {/* The small print is as wide as the box: small letters do not run into the light. */}
                  <span
                    className="f-home__meta"
                    // A way to begin has its sign before its name: its line stands under the name.
                    style={entry.kind === 'start' ? { ...print, marginLeft: fit.size } : print}
                  >
                    <SmallLine entry={entry} said={!fit.say} brief={brief} room={room} />
                  </span>
                  {fit.say && (
                    <span className="f-home__say" style={print}>
                      <span className="f-home__line">
                        <Said entry={entry} brief={brief} room={room} />
                      </span>
                    </span>
                  )}
                  {fit.cut && <Tip label={entry.title} above wide />}
                </span>
                {acts === 1 && <OpenIt style={actsAt} />}
              </button>
              {acts === 2 && !naming && (
                <Answer
                  key={chat!.chat.request}
                  chat={entry.id}
                  ask={chat!.chat.request!}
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

import { useState, type CSSProperties } from 'react'
import { Tip } from '../../Tip'
import { ACT, ACTS_GAP, Answer, OpenIt } from './Answer'
import { answering, BELOW } from './Bands'
import type { HomeEntry } from './data'
import { Facts, hasCode, lineOf, Mark, markWidth, nameOf, Said, SLACK, type Room } from './entry'
import { onListKey } from './keys'
import {
  arcPath,
  linesIn,
  QUIET_GAP,
  QUIET_LINE,
  QUIET_SMALL,
  trackingOf,
  type QuietLayout,
} from './layout'
import { Light } from './Light'
import { bandSteps, css, spreadOf, type HomeColours } from './palette'
import { pointAt } from './point'
import { Rename } from './Rename'
import { cutTo, measureTitle, titleCut } from './words'

/** Its columns: the names, then the projects as a share of the row, then the times and the space
    between them in em. In a box narrower than `TIGHT` they stand closer. */
const COLUMNS = { folder: 0.24, age: 3.2, gap: 1.2 }
const CLOSER = { folder: 0.26, age: 2.6, gap: 0.9 }
const TIGHT = 560
/** A row's own edge on both sides, in line with what is typed in the box under it. */
const EDGE = 16
/** The space between a name and its state, in em. */
const APART = 1
/** The answers' height, and how much of a row lies outside its own shape. */
const ACTS = 32
const INSET = 2

/** The light an arc gets, from the nearest outwards: a good deal less than a band, and what more it
    has while its row is pointed at. */
const PEAKS = [7.6, 8.3, 8, 7.8, 7.5, 7.2, 7] as const
const HOT = 5

/** One thin arc of light for each row: a line from where the row ends, on the line its words stand
    on, that opens to the row's own height as it turns. */
function Arcs({
  layout,
  lines,
  foot,
  colours: five,
  cell,
  idle,
  sliding,
  hot,
}: {
  layout: QuietLayout
  /** Where each row's words stand, from the page's top. */
  lines: readonly number[]
  foot: number
  colours: HomeColours
  cell: number
  idle: boolean
  sliding: boolean
  /** The row pointed at. */
  hot: number | null
}) {
  const colours = spreadOf(five, layout.bands.length)
  const { cx, cy, gap, box } = layout
  return (
    <div className="f-home__sky" aria-hidden>
      {layout.bands.map((band) => {
        const line = cy - lines[band.index]!
        const peak = PEAKS[band.index]! + (hot === band.index ? HOT : 0)
        const steps = bandSteps(colours, band.index, 'bare')
        return (
          <div
            key={band.index}
            className="f-home__shape"
            style={{
              clipPath: `path("${arcPath(layout, band, line, gap + box, foot)}")`,
              background: `linear-gradient(90deg, ${css(steps[Math.round(peak)]!)} ${cx}px, transparent ${cx}px)`,
            }}
          >
            <Light
              band={{
                inner: band.inner,
                outer: band.outer,
                peak,
                steps,
                below: foot - cy,
                cell,
                line,
              }}
              layout={layout}
              idle={idle}
              sliding={sliding}
            />
          </div>
        )
      })}
    </div>
  )
}

/** Where letters of this size stand in a line of `high`, from its top. */
const standsAt = (high: number, size: number) => Math.round(high / 2 + size * 0.35)

/**
 * Quiet: the same chats as a list over the chat box and as wide as it, the one that matters most
 * nearest to the box and larger, with the bands' light turned down to one arc for each row. Every
 * row has its project and its time in the same two columns.
 */
export function Quiet({
  entries,
  layout,
  lift,
  height,
  colours,
  cell,
  family,
  idle,
  sliding,
  arcs,
  renaming,
  typed,
  menu,
  onRename,
  onPick,
  onMenu,
}: {
  entries: readonly HomeEntry[] | null
  layout: QuietLayout
  /** How far it has gone up, to make room for a chat box that grew. */
  lift: number
  height: number
  colours: HomeColours
  cell: number
  /** The names' font. */
  family: string
  idle: boolean
  sliding: boolean
  arcs: boolean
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
  const [hot, setHot] = useState<number | null>(null)
  const { bands, gap, box, name, first, two } = layout
  if (!bands.length) return null
  const foot = height + BELOW + Math.ceil(lift / 396) * 396
  const top = bands.at(-1)!.top
  const { folder, age, gap: space } = box < TIGHT ? CLOSER : COLUMNS
  const inside = box - 2 * EDGE
  const columns: CSSProperties = {
    gridTemplateColumns: `minmax(0, 1fr) ${Math.round(inside * folder)}px ${age}em`,
    columnGap: `${space}em`,
  }
  const small = { family, size: name }
  const nameRoom = inside - Math.round(inside * folder) - (age + 2 * space) * name

  /** The first chat's name: on one line, on two a little smaller, or as much of it as they hold. */
  const firstName = (title: string) => {
    const at = (size: number) => linesIn(measureTitle(title, family), size, nameRoom)
    const lines = at(first) > 1 ? 2 : 1
    const size = lines === 2 ? two : first
    const shown =
      at(size) > lines
        ? titleCut(title, { size, lines, say: true, cut: true }, nameRoom, family)
        : title
    return { size, lines, shown }
  }
  /** The line the words of a row stand on, where its arc begins. */
  const lines = bands.map((band, i) => {
    const chat = i ? undefined : entries?.[0]
    if (!chat) return band.top + standsAt(band.height, name)
    const { size, lines: many } = firstName(chat.title)
    const block = many * size * QUIET_LINE + QUIET_GAP + QUIET_SMALL * name
    return band.top + (band.height - block) / 2 + standsAt(size * QUIET_LINE, size)
  })
  return (
    <div
      className="f-home__stage"
      style={
        {
          height: foot,
          transform: lift ? `translateY(${-lift}px)` : undefined,
          '--f-bend': `${layout.cx}px ${layout.cy}px`,
        } as CSSProperties
      }
    >
      {arcs && (
        <Arcs
          layout={layout}
          lines={lines}
          foot={foot}
          colours={colours}
          cell={cell}
          idle={idle}
          sliding={sliding}
          hot={hot}
        />
      )}
      {!!entries?.length && (
        <ul
          className="f-home__quiet"
          style={
            {
              left: gap,
              top,
              width: box,
              height: bands[0]!.top + bands[0]!.height - top,
              '--f-name': `${name}px`,
              '--f-first': `${first}px`,
            } as CSSProperties
          }
          onKeyDown={onListKey}
          onPointerLeave={() => {
            setHot(null)
            pointAt(undefined)
          }}
          onBlur={() => setHot(null)}
        >
          {entries.slice(0, bands.length).map((entry, i) => {
            const chat = entry.kind === 'chat' ? entry : null
            const naming = entry.id === renaming
            const waits = chat?.reason === 'waiting' && i === 0
            // The line is as wide as the box, less its own edges and the state before the words.
            const words = inside - (chat ? markWidth(chat.reason, small) : 0)
            const { acts, brief } = waits
              ? answering(chat, small, words)
              : { acts: 0, brief: false }
            const actsRoom = acts ? 24 + acts * (ACT + ACTS_GAP) : 0
            const room = { ...small, width: words - actsRoom }
            const line = lineOf(entry)
            const state =
              i > 0 && chat && chat.reason !== 'latest'
                ? APART * name + markWidth(chat.reason, small, 0) + SLACK
                : 0
            const { size, lines, shown } = i
              ? { size: name, lines: 1, shown: cutTo(entry.title, nameRoom - state, small) }
              : firstName(entry.title)
            const cut = shown !== entry.title
            // The answers stand level with the small line, wherever the name leaves it.
            const under = QUIET_SMALL * name
            const block = lines * size * QUIET_LINE + QUIET_GAP + under
            const actsAt = (bands[0]!.height - block + under - ACTS) / 2
            return (
              <li
                key={entry.id}
                style={{ height: bands[i]!.height }}
                onPointerEnter={() => {
                  setHot(i)
                  pointAt(chat?.id)
                }}
                onFocus={() => setHot(i)}
              >
                <button
                  type="button"
                  className="f-home__row"
                  data-home-item=""
                  data-chat={chat?.id}
                  data-first={i === 0 || undefined}
                  data-nearest={i === 0 || undefined}
                  data-reason={chat?.reason}
                  data-menu={(menu !== null && menu === chat?.id) || undefined}
                  data-naming={naming || undefined}
                  style={columns}
                  aria-label={nameOf(entry)}
                  aria-description={line}
                  onClick={(e) =>
                    onPick(
                      entry,
                      e.currentTarget.querySelector<HTMLElement>('.f-home__name'),
                      e.ctrlKey || e.metaKey,
                    )
                  }
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault()
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) onPick(entry, null, true)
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
                  <span className="f-home__called yl-tipped">
                    <span
                      className="f-home__name"
                      data-lines={lines}
                      style={
                        i
                          ? {}
                          : { fontSize: size, letterSpacing: `${trackingOf(size).toFixed(4)}em` }
                      }
                    >
                      {shown}
                    </span>
                    {i > 0 && chat && <Mark reason={chat.reason} />}
                    {cut && <Tip label={entry.title} above wide />}
                  </span>
                  {chat ? <Facts entry={entry} /> : i > 0 && <Words entry={entry} room={room} />}
                  {i === 0 && (line || (chat && chat.reason !== 'latest')) && (
                    <span className="f-home__facts" style={{ paddingRight: actsRoom }}>
                      {chat && <Mark reason={chat.reason} />}
                      <Words entry={entry} brief={brief} room={room} />
                    </span>
                  )}
                  {acts === 1 && !naming && <OpenIt style={{ bottom: actsAt - INSET }} />}
                </button>
                {acts === 2 && !naming && (
                  <Answer
                    key={chat!.chat.request}
                    chat={entry.id}
                    ask={chat!.chat.request!}
                    style={{ bottom: actsAt }}
                  />
                )}
                {naming && (
                  <Rename
                    title={entry.title}
                    typed={typed}
                    onDone={(title, byKey) => onRename(entry.id, title, byKey)}
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

const Words = ({
  entry,
  brief = false,
  room,
}: {
  entry: HomeEntry
  brief?: boolean
  room: Room
}) =>
  lineOf(entry) ? (
    <span className="f-home__line" data-code={hasCode(entry) || undefined}>
      <Said entry={entry} brief={brief} room={room} />
    </span>
  ) : null

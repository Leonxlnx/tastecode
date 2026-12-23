import { useState, type CSSProperties } from 'react'
import { ACT, ACTS_GAP, Answer, OpenIt } from './Answer'
import { answering, BELOW } from './Bands'
import type { HomeEntry } from './data'
import { Facts, lineOf, Mark, nameOf, Said, StartMark } from './entry'
import { onListKey } from './keys'
import { bandPath, type QuietLayout } from './layout'
import { Light } from './Light'
import { bandSteps, spreadOf, type HomeColours } from './palette'
import { Rename } from './Rename'
import { REASON_WORDS } from './words'

/** In a box narrower than this the columns stand closer. */
const TIGHT = 560

/** The light an arc gets, from the nearest outwards: a good deal less than a band, and what more it
    has while its row is pointed at. */
const PEAKS = [7.6, 8.3, 8, 7.8, 7.5, 7.2, 7] as const
const HOT = 5

/** One thin arc of light for each row, from where the row ends around the chat box. */
function Arcs({
  layout,
  foot,
  colours: five,
  cell,
  idle,
  sliding,
  hot,
}: {
  layout: QuietLayout
  foot: number
  colours: HomeColours
  cell: number
  idle: boolean
  sliding: boolean
  /** The row pointed at. */
  hot: number | null
}) {
  const colours = spreadOf(five, layout.bands.length)
  return (
    <div className="f-home__sky" aria-hidden>
      {layout.bands.map((band) => (
        <div
          key={band.index}
          className="f-home__shape"
          style={{ clipPath: `path("${bandPath(layout, band, foot)}")` }}
        >
          <Light
            band={{
              inner: band.inner,
              outer: band.outer,
              peak: PEAKS[band.index]! + (hot === band.index ? HOT : 0),
              steps: bandSteps(colours, band.index, 'bare'),
              below: foot - layout.cy,
              cell,
            }}
            layout={layout}
            idle={idle}
            sliding={sliding}
          />
        </div>
      ))}
    </div>
  )
}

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
  idle,
  sliding,
  arcs,
  card,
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
  idle: boolean
  sliding: boolean
  arcs: boolean
  /** A wallpaper is behind it: the list has a ground of its own. */
  card: boolean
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
  const { bands, gap, box, name, first } = layout
  if (!bands.length) return null
  const foot = height + BELOW + Math.ceil(lift / 396) * 396
  const top = bands.at(-1)!.top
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
          data-card={card || undefined}
          data-tight={box < TIGHT || undefined}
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
          onPointerLeave={() => setHot(null)}
          onBlur={() => setHot(null)}
        >
          {entries.slice(0, bands.length).map((entry, i) => {
            const chat = entry.kind === 'chat' ? entry : null
            const naming = entry.id === renaming
            const waits = chat?.reason === 'waiting' && i === 0
            // The line is as wide as the box, less its own edges and the sign before the words.
            const sign = 1.4 * name + REASON_WORDS.waiting.length * 0.56 * name
            const { acts, brief } = waits
              ? answering(chat, { meta: name, say: true, width: box - 32 - sign })
              : { acts: 0, brief: false }
            const line = lineOf(entry)
            return (
              <li
                key={entry.id}
                style={{ height: bands[i]!.height }}
                onPointerEnter={() => setHot(i)}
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
                  <span className="f-home__called">
                    <span className="f-home__name">
                      {entry.kind === 'start' && <StartMark id={entry.id} />}
                      {entry.title}
                    </span>
                    {i > 0 && chat && <Mark reason={chat.reason} />}
                  </span>
                  {chat ? <Facts entry={entry} /> : i > 0 && <Words entry={entry} />}
                  {i === 0 && (line || (chat && chat.reason !== 'latest')) && (
                    <span
                      className="f-home__facts"
                      style={waits ? { paddingRight: 24 + acts * (ACT + ACTS_GAP) } : {}}
                    >
                      {chat && <Mark reason={chat.reason} />}
                      <Words entry={entry} brief={brief} />
                    </span>
                  )}
                  {acts === 1 && !naming && <OpenIt style={{}} />}
                </button>
                {acts === 2 && !naming && (
                  <Answer
                    key={chat!.chat.request}
                    chat={entry.id}
                    ask={chat!.chat.request!}
                    style={{}}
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

const Words = ({ entry, brief = false }: { entry: HomeEntry; brief?: boolean }) =>
  lineOf(entry) ? (
    <span className="f-home__line">
      <Said entry={entry} brief={brief} />
    </span>
  ) : null

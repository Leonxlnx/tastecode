import type { CSSProperties } from 'react'
import { BELOW } from './Bands'
import type { HomeEntry } from './data'
import { lineOf, Mark, nameOf, Said, StartMark } from './entry'
import { onListKey } from './keys'
import { bandPath, type QuietLayout } from './layout'
import { Light } from './Light'
import { bandSteps, type HomeColours } from './palette'
import { Rename } from './Rename'

/** The light Quiet's two arcs get: the same as the bands', turned down. */
const PEAKS = [5.6, 4.8] as const

/** Quiet's two arcs around the box and its list: the bands' light without the bands. */
export function QuietArcs({
  layout,
  height,
  colours,
  cell,
  idle,
  sliding,
}: {
  layout: QuietLayout
  height: number
  colours: HomeColours
  cell: number
  idle: boolean
  sliding: boolean
}) {
  return (
    <div
      className="f-home__stage f-home__sky"
      style={
        { '--f-bend': `${layout.cx}px ${layout.cy}px`, height: height + BELOW } as CSSProperties
      }
      aria-hidden
    >
      {layout.bands.map((band) => (
        <div
          key={band.index}
          className="f-home__shape"
          style={{ clipPath: `path("${bandPath(layout, band, height + BELOW)}")` }}
        >
          <Light
            band={{
              inner: band.inner,
              outer: band.outer,
              innerX: band.innerX,
              outerX: band.outerX,
              peak: PEAKS[band.index]!,
              steps: bandSteps(colours, band.index, 'bare'),
              below: height + BELOW - layout.cy,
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
 * Quiet's list: the same chats over the chat box and as wide as it, the one that matters most right
 * at the box, as on the bands: a large title with its line. The others are one plain row each.
 */
export function QuietList({
  entries,
  rows,
  card,
  renaming,
  menu,
  onRename,
  onPick,
  onMenu,
}: {
  entries: readonly HomeEntry[] | null
  /** How many of them have room. */
  rows: number
  /** A wallpaper is behind it: the list has a ground of its own. */
  card: boolean
  renaming: string | null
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
  if (!entries?.length || !rows) return null
  return (
    <ul className="f-home__quiet" data-card={card || undefined} onKeyDown={onListKey}>
      {entries.slice(0, rows).map((entry, i) => {
        const chat = entry.kind === 'chat' ? entry : null
        const naming = entry.id === renaming
        const folder = chat?.chat.folder
        const facts = (
          <>
            {chat && <Mark reason={chat.reason} />}
            {folder && <span className="f-home__folder">{folder}</span>}
            {chat && <span className="f-home__when">{chat.age}</span>}
          </>
        )
        return (
          <li key={entry.id}>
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
              aria-description={lineOf(entry)}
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
              <span className="f-home__name">
                {entry.kind === 'start' && <StartMark id={entry.id} />}
                {entry.title}
              </span>
              <span className="f-home__facts">
                {facts}
                {(i === 0 || !chat) && lineOf(entry) && (
                  <span className="f-home__line">
                    <Said entry={entry} />
                  </span>
                )}
              </span>
            </button>
            {naming && (
              <Rename
                title={entry.title}
                onDone={(title, byKey) => onRename(entry.id, title, byKey)}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

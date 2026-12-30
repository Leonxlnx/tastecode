/**
 * The folders and single chats of the import picker (ImportPicker.tsx). Only what is in view is
 * drawn, however many there are.
 *
 * A folder opens in its place: what stands under it slides down and uncovers its chats, and covers
 * them again as it closes. Both edges run on one curve, so nothing is ever drawn over anything else,
 * and what is pushed out of the view is seen going. A folder opened at the list's foot brings its
 * chats into view with the same move.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SearchIcon } from '../../icons'
import { CheckIcon, ChevronIcon } from '../../pages/NavIcons'
import { reducedMotion } from '../../pages/motion'
import { ProviderLogo } from '../../ProviderLogo'
import { age } from '../../when'
import {
  firstBelow,
  LINE_HEIGHT,
  offsetsOf,
  placeOf,
  plural,
  ROW_HEIGHT,
  type Mark,
  type Row,
} from './picker'

const OVERSCAN = 6
const MOVE_MS = 280
/** The app's own glide (--nd-glide). */
const GLIDE = 'cubic-bezier(0.25, 1, 0.5, 1)'
/** The list fades towards an edge it goes on past (desktop.css): a row there stands clear of it. */
const CLEAR = 10
/** How long the rows take to come in as the list does (import-picker.css). */
const CAME_MS = 700

type ProjectRow = Extract<Row, { kind: 'project' }>

/** A folder on its way open or closed, and how the list stood before. */
type Turn = {
  key: string
  opens: boolean
  rows: Row[]
  tops: number[]
  whole: number
  scroll: number
  /** How much of its chats was to be seen: turned again halfway, it goes on from there. */
  shown: number
}

const folderAt = (rows: readonly Row[], key: string) =>
  rows.findIndex((row) => row.kind === 'project' && row.key === key)

/** How many chats stand under the folder at `at`. */
function chatsUnder(rows: readonly Row[], at: number): number {
  let end = at + 1
  while (rows[end]?.kind === 'chat') end++
  return end - at - 1
}

/** How much of a folder's chats its closing or opening edge leaves to be seen, right now. */
function shownOf(pocket: HTMLElement | undefined, whole: number): number {
  if (!pocket) return whole
  const cut = /^inset\(\S+ \S+ ([\d.]+)px/.exec(getComputedStyle(pocket).clipPath)
  return whole - (cut ? Number(cut[1]) : 0)
}

export function ChatRows({
  rows,
  height,
  lines = false,
  now,
  empty,
  logoOf,
  onProject,
  onChat,
  onOpen,
}: {
  rows: Row[]
  height: number
  /** The first start's box: every row one line, and the list as high as it is given. */
  lines?: boolean
  now: number
  empty: string
  logoOf: (agent: string) => string
  onProject: (row: ProjectRow, on: boolean) => void
  onChat: (id: string, on: boolean) => void
  onOpen: (key: string) => void
}) {
  const heights = lines ? LINE_HEIGHT : ROW_HEIGHT
  const box = useRef<HTMLDivElement>(null)
  const pockets = useRef(new Map<string, HTMLElement>())
  const [top, setTop] = useState(0)
  const [turn, setTurn] = useState<Turn | null>(null)
  const { tops, height: whole } = useMemo(() => offsetsOf(rows, heights), [rows, heights])
  const tall = (whole: number) => (lines ? height : Math.min(height, whole + 8))

  // The rows of the first view come in one after the other; what is scrolled to is simply there.
  const [came, setCame] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setCame(true), CAME_MS)
    return () => clearTimeout(timer)
  }, [])

  const frame = useRef(0)
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  const onScroll = () => {
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      setTop(box.current?.scrollTop ?? 0)
    })
  }

  const toggle = (row: ProjectRow) => {
    const list = box.current
    if (list && !reducedMotion() && 'animate' in list) {
      const chats = chatsUnder(rows, folderAt(rows, row.key)) * heights.chat
      const pocket = pockets.current.get(row.key)
      setTurn({
        key: row.key,
        opens: !row.open,
        rows,
        tops,
        whole,
        scroll: list.scrollTop,
        shown: row.open
          ? shownOf(pocket, chats)
          : pocket
            ? shownOf(pocket, pocket.offsetHeight)
            : 0,
      })
    }
    onOpen(row.key)
  }

  const turned = turn ? folderAt(rows, turn.key) : -1
  useLayoutEffect(() => {
    const list = box.current
    if (!turn || !list || turned < 0) return
    const shift = Math.abs(whole - turn.whole)
    const view = tall(whole)
    const head = tops[turned]!
    const foot = head + heights.project
    // What was opened comes into view as far as there is room, its folder never leaving it.
    let scroll = turn.scroll
    if (turn.opens) scroll = Math.max(scroll, Math.min(head - CLEAR, foot + shift + CLEAR - view))
    scroll = Math.max(0, Math.min(scroll, whole - view))
    list.scrollTop = scroll
    setTop(scroll)

    const by = scroll - turn.scroll
    const from = Math.min(turn.shown, view)
    // Farther than the view is high nobody sees it go.
    const to = turn.opens ? Math.min(shift, view) : 0
    const running: Animation[] = []
    const move = (el: Element, at: number, till: number) => {
      if (at !== till)
        running.push(
          el.animate(
            [{ transform: `translateY(${at}px)` }, { transform: `translateY(${till}px)` }],
            { duration: MOVE_MS, easing: GLIDE, fill: 'both' },
          ),
        )
    }
    for (const el of list.querySelectorAll<HTMLElement>('[data-at]')) {
      const at = Number(el.dataset['at'])
      const own = tops[at]! + (el.dataset['pocket'] === undefined ? 0 : heights.project)
      if (at <= turned) move(el, own + by, own)
      else {
        const closed = own - (turn.opens ? shift : 0)
        move(el, closed + from + by, closed + to)
      }
    }
    const pocket = pockets.current.get(turn.key)
    if (pocket) {
      const full = pocket.offsetHeight
      const cut = (seen: number) => `inset(0px 0px ${full - seen}px)`
      running.push(
        pocket.animate([{ clipPath: cut(from) }, { clipPath: cut(to) }], {
          duration: MOVE_MS,
          easing: GLIDE,
          fill: 'both',
        }),
      )
      if (!turn.opens)
        running.push(
          pocket.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' }),
        )
      else if (from === 0)
        for (const [i, chat] of [...pocket.children].entries())
          running.push(
            chat.animate(
              [
                { opacity: 0, translate: '0 -6px' },
                { opacity: 1, translate: '0 0' },
              ],
              {
                duration: 200,
                delay: Math.min(i, 8) * 16,
                easing: 'ease-out',
                fill: 'backwards',
              },
            ),
          )
    }
    const over = setTimeout(() => setTurn((was) => (was === turn ? null : was)), MOVE_MS)
    return () => {
      clearTimeout(over)
      for (const one of running) one.cancel()
    }
    // Once for each turn, as it is drawn.
  }, [turn])

  /** The rows in view, and a few around them. */
  const inView = (rows: Row[], tops: number[], top: number): [number, number] => {
    const first = firstBelow(tops, rows, top, heights)
    let last = first
    while (last < rows.length && tops[last]! < top + height) last++
    return [Math.max(0, first - OVERSCAN), Math.min(rows.length, last + OVERSCAN)]
  }
  const drawn = new Set<number>()
  const [first, last] = inView(rows, tops, top)
  for (let i = first; i < last; i++) drawn.add(i)
  if (turn && turned >= 0) {
    const [was, till] = inView(turn.rows, turn.tops, turn.scroll)
    const more = turn.opens ? chatsUnder(rows, turned) : 0
    const less = turn.opens ? 0 : chatsUnder(turn.rows, turned)
    // What stood in view is seen going, too: over the folder in its place, under it moved on.
    for (let i = was; i < till; i++) {
      if (i <= turned) drawn.add(i)
      else if (i > turned + less && i + more - less < rows.length) drawn.add(i + more - less)
    }
  }

  const folder = (row: ProjectRow, at: number) => {
    const { name, place } = placeOf(row.project)
    const { folder } = row.project
    const source = row.agent.source
    return (
      <div
        key={`p:${row.key}`}
        data-at={at}
        className="yl-ip__row yl-ip__row--project"
        style={{ transform: `translateY(${tops[at]}px)`, height: heights.project }}
      >
        <button
          className="yl-ip__hit yl-hov"
          role="checkbox"
          aria-checked={ariaChecked(row.mark)}
          onClick={() => onProject(row, row.mark !== 'all')}
        >
          <Tick mark={row.mark} />
          <span className="yl-ip__logo" title={source.name}>
            <ProviderLogo src={logoOf(source.agent ?? source.id)} />
          </span>
          <span className="yl-ip__words">
            <span className="yl-ip__name">{name}</span>
            <span className="yl-ip__about-row" title={folder.label}>
              {place}
              {folder.missing
                ? ' · Folder not found'
                : folder.isProject
                  ? ' · Already a project'
                  : ''}
            </span>
          </span>
          <span className="yl-ip__tally">
            {row.chosen > 0 && row.chosen < row.shown
              ? `${row.chosen} of ${row.shown}`
              : plural(row.shown, 'chat')}
          </span>
          <span className="yl-ip__day">{age(row.project.updatedAt, now)}</span>
        </button>
        <button
          className="yl-ip__fold yl-hov"
          aria-expanded={row.open}
          aria-label={row.open ? `Hide the chats in ${name}` : `Show the chats in ${name}`}
          onClick={() => toggle(row)}
        >
          <ChevronIcon size={14} />
        </button>
      </div>
    )
  }

  const chat = (row: Extract<Row, { kind: 'chat' }>, y: number) => (
    <div
      key={`c:${row.key}`}
      className="yl-ip__row yl-ip__row--chat"
      style={{ transform: `translateY(${y}px)`, height: heights.chat }}
    >
      <button
        className="yl-ip__hit yl-hov"
        role="checkbox"
        aria-checked={row.chosen}
        onClick={() => onChat(row.chat.id, !row.chosen)}
      >
        <Tick mark={row.chosen ? 'all' : 'none'} />
        <span className="yl-ip__name yl-ip__name--chat">{row.chat.title || 'Untitled chat'}</span>
        <span className="yl-ip__day">
          {row.chat.pinned && 'Pinned · '}
          {age(row.chat.updatedAt, now)}
        </span>
      </button>
    </div>
  )

  /** A folder's chats: what is under it uncovers them, so they stand in a room of their own. */
  const pocket = (key: string, at: number, from: Row[], under: number, seen: number[]) => (
    <div
      key={`in:${key}`}
      ref={(el) => {
        if (el) pockets.current.set(key, el)
        else pockets.current.delete(key)
      }}
      data-at={at}
      data-pocket=""
      className="yl-ip__pocket"
      inert={from !== rows}
      style={{
        transform: `translateY(${tops[at]! + heights.project}px)`,
        height: chatsUnder(from, under) * heights.chat,
      }}
    >
      {seen.map((i) =>
        chat(from[i] as Extract<Row, { kind: 'chat' }>, (i - under - 1) * heights.chat),
      )}
    </div>
  )

  const list = []
  const order = [...drawn].sort((a, b) => a - b)
  for (let n = 0; n < order.length;) {
    const at = order[n]!
    const row = rows[at]!
    if (row.kind === 'project') {
      list.push(folder(row, at))
      n += 1
    } else if (row.kind === 'chat') {
      let under = at
      while (rows[under]!.kind === 'chat') under--
      const seen = []
      for (; n < order.length && rows[order[n]!]!.kind === 'chat'; n++) seen.push(order[n]!)
      list.push(pocket(rows[under]!.key, under, rows, under, seen))
    } else n += 1
    // The chats of the one that closes, as they were, until they are covered.
    if (turn && !turn.opens && at === turned && chatsUnder(rows, at) === 0) {
      const [was, till] = inView(turn.rows, turn.tops, turn.scroll)
      const seen = []
      for (let i = Math.max(was, at + 1); i < till && turn.rows[i]!.kind === 'chat'; i++)
        seen.push(i)
      list.push(pocket(turn.key, at, turn.rows, at, seen))
    }
  }

  return (
    <div
      ref={box}
      className="yl-ip__list"
      data-came={came || undefined}
      data-turning={turn ? '' : undefined}
      style={{ height: rows.length === 0 && !lines ? undefined : tall(whole) }}
      onScroll={onScroll}
      role="group"
      aria-label="Chats found"
    >
      {rows.length === 0 ? (
        <p className="yl-ip__empty">{empty}</p>
      ) : (
        <div className="yl-ip__rows" style={{ height: whole }}>
          {list}
        </div>
      )}
    </div>
  )
}

/** The search over folders and chats. */
export function FindChats({
  value,
  onChange,
  away = false,
}: {
  value: string
  onChange: (query: string) => void
  /** Kept in its place, out of sight and out of reach. */
  away?: boolean
}) {
  return (
    <label className="yl-ip__find" data-away={away || undefined} inert={away}>
      <SearchIcon size={14} />
      <input
        className="yl-ip__query"
        type="search"
        value={value}
        placeholder="Search"
        aria-label="Search folders and chats"
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}

function Tick({ mark }: { mark: Mark }) {
  return (
    <span className="yl-ip__tick" data-mark={mark} aria-hidden>
      {mark === 'all' ? (
        <CheckIcon size={12} />
      ) : mark === 'some' ? (
        <span className="yl-ip__dash" />
      ) : null}
    </span>
  )
}

const ariaChecked = (mark: Mark) => (mark === 'some' ? 'mixed' : mark === 'all')

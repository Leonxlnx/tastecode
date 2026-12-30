import {
  memo,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { FindLeaves, Folds } from './folds'
import { shiftView } from './follow'

/** About as many rows as are made, and taken away, together. */
export const CHUNK = 20
/** A run of as many rows as this is simply all there. */
export const FEW = 80
/** How far beyond the view's edges the rows are there. */
const NEAR_PX = 600
/** How many chunks come in with each frame while Find looks for words, and leave after it. */
const FILL = 3
/** A row with its gap (a step's, chat.css), until it was measured. */
const ROW_PX = 29

function scrollerOf(el: Element) {
  let box = el.parentElement
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
  return box
}

const one = () => 1

/** Where each chunk begins and how many rows it counts for, the chunks filled up in order. */
export function chunksOf(count: number, weigh: (at: number) => number) {
  const chunks: { from: number; to: number; weight: number }[] = []
  for (let at = 0; at < count; at++) {
    const weight = weigh(at)
    const last = chunks.at(-1)
    if (last && last.weight + weight <= CHUNK) {
      last.to = at + 1
      last.weight += weight
    } else chunks.push({ from: at, to: at + 1, weight })
  }
  return chunks
}

interface Rows {
  count: number
  children: (at: number) => ReactNode
  /** About how many rows' height row `at` takes (one). */
  weigh?: (at: number) => number
  /** The class of the boxes the rows of a long run stand in, for styles that name their parent. */
  within?: string
}

/**
 * The rows of a list that can be very long: a turn that renamed something everywhere has
 * thousands of steps, and changed as many files. Made all at once they froze the window for
 * seconds and made every scroll after that slow. Of a long list only the rows near what you
 * see are there; the others are an empty space as tall as they were, or will about be.
 */
export function LongRows({ count, children, weigh, within }: Rows) {
  const chunks = chunksOf(count, weigh ?? one)
  const rows = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, at) => children(from + at))
  if (chunks.reduce((sum, chunk) => sum + chunk.weight, 0) <= FEW) return <>{rows(0, count)}</>
  return (
    <Chunks weights={chunks.map((chunk) => chunk.weight)} within={within}>
      {(chunk) => rows(chunks[chunk]!.from, chunks[chunk]!.to)}
    </Chunks>
  )
}

interface Near {
  /** The chunks that are there. */
  made: ReadonlySet<number>
  /** How tall the chunks that left were. */
  heights: ReadonlyMap<number, number>
}

/** The rows of one chunk: those that are there are not drawn anew when others come or go. */
const Chunk = memo(function Chunk({
  at,
  children,
}: {
  at: number
  children: (chunk: number) => ReactNode
}) {
  return children(at)
})

function Chunks({
  weights,
  within,
  children,
}: {
  weights: number[]
  within: string | undefined
  children: (chunk: number) => ReactNode
}) {
  // Which rows are open is kept by the chat's column (Folds): there, rows can go and come back.
  const folds = useContext(Folds)
  const canLeave = folds !== null
  const leaving = useContext(FindLeaves)
  const searching = folds?.searching === true && !leaving
  const count = weights.length
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLElement | null>(null)
  const [near, setNear] = useState<Near>(() => ({ made: new Set([0]), heights: new Map() }))
  /** For Find, which reads the page: the chunks before this one are there wherever you are. */
  const [filled, setFilled] = useState(0)
  // The last chunk always is: a run that still grows shows its newest rows at once.
  const isShown = (chunk: number) => chunk === count - 1 || near.made.has(chunk)
  const isMade = (chunk: number) => isShown(chunk) || chunk < filled
  const spaceOf = (chunk: number) => near.heights.get(chunk) ?? weights[chunk]! * ROW_PX

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    scroller.current = scrollerOf(el)
    const watch = new IntersectionObserver(
      (entries) =>
        setNear((was) => {
          const made = new Set(was.made)
          const heights = new Map(was.heights)
          let changed = false
          for (const { target, isIntersecting, boundingClientRect: box } of entries) {
            const chunk = Number((target as HTMLElement).dataset['chunk'])
            if (isIntersecting === made.has(chunk)) continue
            if (isIntersecting) made.add(chunk)
            // No height: the list is folded or in a tab out of sight, not scrolled away.
            else if (canLeave && box.height > 0) {
              made.delete(chunk)
              heights.set(chunk, box.height)
            } else continue
            changed = true
          }
          return changed ? { made, heights } : was
        }),
      { root: scroller.current, rootMargin: `${NEAR_PX}px 0px` },
    )
    for (const child of el.children) watch.observe(child)
    return () => watch.disconnect()
  }, [count, canLeave])

  // Some with each frame: thousands of rows at once would hold up the letters being typed, and
  // the bar as it closes.
  useLayoutEffect(() => {
    const goal = searching ? count : 0
    if (filled === goal) return
    const frame = requestAnimationFrame(() =>
      setFilled(filled < goal ? Math.min(goal, filled + FILL) : Math.max(goal, filled - FILL)),
    )
    return () => cancelAnimationFrame(frame)
  }, [searching, filled, count])

  // Rows that come in above what you see can be taller than the space that stood for them (a
  // text of many lines, a row that was opened): what you see stays where it is. Those that come
  // in under the ones that stay move nothing, so scrolling down reads no layout here.
  const drawn = useRef(near)
  useLayoutEffect(() => {
    const before = drawn.current
    drawn.current = near
    const el = root.current
    const box = scroller.current
    if (!el || !box || before === near) return
    const stay = [...near.made].filter((chunk) => before.made.has(chunk))
    const until = stay.length ? Math.max(...stay) : count - 1
    if (![...near.made].some((chunk) => chunk < until && !before.made.has(chunk))) return
    const top = box.getBoundingClientRect().top
    let grew = 0
    let above = 0
    for (let chunk = 0; chunk < until; chunk++) {
      if (!near.made.has(chunk) || before.made.has(chunk)) continue
      const { height, bottom } = el.children[chunk]!.getBoundingClientRect()
      grew += height - spaceOf(chunk)
      if (bottom - grew <= top) above = grew
    }
    if (Math.abs(above) >= 1) shiftView(box, above)
  })

  // One that is there for Find alone is as tall as its space, and the browser leaves it undrawn.
  const styleOf = (chunk: number): CSSProperties | undefined => {
    if (isShown(chunk)) return undefined
    const height = spaceOf(chunk)
    return isMade(chunk)
      ? { contentVisibility: 'auto', containIntrinsicHeight: `${height}px` }
      : { height }
  }

  return (
    <div ref={root} className="yl-long" data-filling={(searching && filled < count) || undefined}>
      {weights.map((_, chunk) => (
        <div
          key={chunk}
          className={within}
          data-chunk={chunk}
          data-for-find={(isMade(chunk) && !isShown(chunk)) || undefined}
          style={styleOf(chunk)}
        >
          {isMade(chunk) && <Chunk at={chunk}>{children}</Chunk>}
        </div>
      ))}
    </div>
  )
}

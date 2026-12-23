import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Folds } from './folds'

/** About as many rows as are made, and taken away, together. */
export const CHUNK = 20
/** A run of as many rows as this is simply all there. */
export const FEW = 80
/** How far beyond the view's edges the rows are there. */
const NEAR_PX = 600
/** How many chunks come in with each frame while Find looks for words. */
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
export function LongRows({ count, children, weigh = one, within }: Rows) {
  const chunks = chunksOf(count, weigh)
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
  const searching = folds?.searching === true
  const count = weights.length
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLElement | null>(null)
  const [near, setNear] = useState<Near>(() => ({ made: new Set([0]), heights: new Map() }))
  /** For Find, which reads the page: the chunks before this one are there wherever you are. */
  const [filled, setFilled] = useState(0)
  // The last chunk always is: a run that still grows shows its newest rows at once.
  const isMade = (chunk: number) => chunk === count - 1 || near.made.has(chunk) || chunk < filled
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

  // Some with each frame: thousands of rows at once would hold up the letters being typed.
  useEffect(() => {
    if (!searching) return
    const el = root.current
    let made = 0
    let frame = requestAnimationFrame(function fill() {
      made += FILL
      const whole = made >= (el?.children.length ?? 0)
      setFilled(whole ? Infinity : made)
      if (!whole) frame = requestAnimationFrame(fill)
    })
    return () => {
      cancelAnimationFrame(frame)
      // They go again, and what you see stays where it is: each box keeps its height.
      const tall = [...(el?.children ?? [])].map((box) => box.getBoundingClientRect().height)
      setNear((was) => ({
        made: was.made,
        heights: new Map([
          ...was.heights,
          ...tall.flatMap((height, chunk) => (height > 0 ? [[chunk, height] as const] : [])),
        ]),
      }))
      setFilled(0)
    }
  }, [searching])

  // Rows that come in above what you see can be taller than the space that stood for them (a
  // text of many lines, a row that was opened): what you see stays where it is. Those that come
  // in under the ones that stay move nothing, so scrolling down reads no layout here.
  const drawn = useRef({ near, filled })
  useLayoutEffect(() => {
    const before = drawn.current
    drawn.current = { near, filled }
    const el = root.current
    const box = scroller.current
    if (!el || !box || (before.near === near && before.filled === filled)) return
    const chunks = weights.map((_, chunk) => chunk)
    const was = new Set(chunks.filter((at) => before.near.made.has(at) || at < before.filled))
    const now = chunks.filter((at) => near.made.has(at) || at < filled)
    const until = now.findLast((chunk) => was.has(chunk)) ?? count - 1
    const came = now.filter((chunk) => chunk < until && !was.has(chunk))
    if (came.length === 0) return
    const top = box.getBoundingClientRect().top
    let grew = 0
    let above = 0
    for (const chunk of came) {
      const { height, bottom } = el.children[chunk]!.getBoundingClientRect()
      grew += height - spaceOf(chunk)
      if (bottom - grew <= top) above = grew
    }
    if (Math.abs(above) >= 1) box.scrollTop += above
  })

  return (
    <div ref={root} className="yl-long">
      {weights.map((_, chunk) => (
        <div
          key={chunk}
          className={within}
          data-chunk={chunk}
          style={isMade(chunk) ? undefined : { height: spaceOf(chunk) }}
        >
          {isMade(chunk) && children(chunk)}
        </div>
      ))}
    </div>
  )
}

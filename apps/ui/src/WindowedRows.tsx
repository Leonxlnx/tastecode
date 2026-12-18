import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Snapshot } from './flip'

/** Rows made beyond each edge of the scroller's visible part. */
export const WINDOW_OVER = 20
/** The made range moves in steps of this many rows, so scrolling redraws only now and then. */
const CHUNK = 10
/** Rows made before the first measure: a first paint that is already about right. */
const FIRST = 60
/** A little longer than a FLIP glide (flip.ts: 340ms): rows gliding out of the made range
    stay until they have arrived. */
const CARRY_MS = 400

type Range = { start: number; end: number }

/** For a FLIP snapshot (flip.ts) of the list: where the rows not made are. Asking also keeps
    the rows made now for the next commit, so they glide to their new place. */
export type WindowPlaces = { current: (() => Snapshot) | null }

/**
 * A long flat list of rows of one height (the sidebar's All chats: with 2,000 chats it made
 * 2,001 rows and 42,244 nodes, took about 2 s to appear, scrolled at 16 frames a second and
 * froze the window for 7.9 s on the way back to Projects). Only the rows near the scroller's
 * visible part are made; one spacer stands for each run of rows not made, so the list keeps
 * its height and every row its place, order and key. The focused row and the rows in `keep`
 * (dragged, renamed, its menu open) are always made, wherever they are.
 *
 * `children(item)` makes one row: a keyed element whose `data-flip` is `flipOf(item)`.
 */
export function WindowedRows<T>({
  items,
  flipOf,
  step,
  scroller,
  keep,
  places,
  children,
}: {
  items: readonly T[]
  /** The row's data-flip key, also what `keep` names. */
  flipOf: (item: T) => string
  /** A row's height with its margin. */
  step: number
  scroller: RefObject<HTMLElement | null>
  keep: readonly (string | null | undefined)[]
  places?: WindowPlaces
  children: (item: T) => ReactNode
}) {
  const mark = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState<Range>(() => ({ start: 0, end: FIRST }))
  const [focused, setFocused] = useState<string | null>(null)
  // The rows made when a FLIP snapshot was taken: made in the next commit too.
  const [carry, setCarry] = useState<readonly string[]>([])
  const count = items.length

  const measure = () => {
    const at = mark.current
    const area = scroller.current
    if (!at || !area) return
    const view = area.getBoundingClientRect()
    const top = at.getBoundingClientRect().top
    let start = Math.max(0, Math.floor((view.top - top) / step) - WINDOW_OVER)
    let end = Math.max(0, Math.ceil((view.bottom - top) / step) + WINDOW_OVER)
    start = Math.floor(start / CHUNK) * CHUNK
    end = Math.max(start, Math.ceil(end / CHUNK) * CHUNK)
    setRange((was) => (was.start === start && was.end === end ? was : { start, end }))
  }

  // After every commit: what is above the list may have grown or shrunk (pins, a fold).
  useLayoutEffect(measure)

  useEffect(() => {
    const area = scroller.current
    if (!area) return
    area.addEventListener('scroll', measure, { passive: true })
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resized?.observe(area)
    return () => {
      area.removeEventListener('scroll', measure)
      resized?.disconnect()
    }
  }, [scroller, step])

  // The focused row stays made while the list scrolls away from it (Tab keeps its place).
  useEffect(() => {
    const group = mark.current?.parentElement
    if (!group) return
    const onFocus = (e: FocusEvent) => {
      const row = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-flip]')
      const key = row && group.contains(row) ? (row.dataset['flip'] ?? null) : null
      setFocused(key)
    }
    group.addEventListener('focusin', onFocus)
    return () => group.removeEventListener('focusin', onFocus)
  }, [])

  useEffect(() => {
    if (!carry.length) return
    const timer = setTimeout(() => setCarry([]), CARRY_MS)
    return () => clearTimeout(timer)
  }, [carry])

  const start = Math.min(range.start, count)
  const end = Math.min(range.end, count)
  const wanted = new Set<string>(carry)
  for (const one of keep) if (one) wanted.add(one)
  if (focused) wanted.add(focused)
  const made: number[] = []
  for (let index = 0; index < count; index++) {
    if ((index >= start && index < end) || (wanted.size && wanted.has(flipOf(items[index]!))))
      made.push(index)
  }

  useLayoutEffect(() => {
    if (!places) return
    places.current = () => {
      const out: Snapshot = new Map()
      const at = mark.current
      if (!at) return out
      const top = at.getBoundingClientRect().top
      // A made row tells where a row sits in its step and how wide it is.
      const first = made[0]
      const sample =
        first === undefined
          ? null
          : at.parentElement?.querySelector<HTMLElement>(
              `[data-flip="${CSS.escape(flipOf(items[first]!))}"]`,
            )
      const box = sample?.getBoundingClientRect()
      const inset = box && first !== undefined ? box.top - top - first * step : 0
      const left = box?.left ?? at.getBoundingClientRect().left
      const width = box?.width ?? at.getBoundingClientRect().width
      const height = box?.height ?? step
      const now = new Set(made)
      for (let index = 0; index < count; index++) {
        if (now.has(index)) continue
        const key = flipOf(items[index]!)
        out.set(key, { box: new DOMRect(left, top + inset + index * step, width, height) })
      }
      setCarry(made.map((index) => flipOf(items[index]!)))
      return out
    }
    return () => {
      places.current = null
    }
  })

  const rows: ReactNode[] = [<div key="window:mark" ref={mark} aria-hidden />]
  let next = 0
  const gap = (from: number, to: number) => (
    <div key={`window:gap:${from}`} aria-hidden style={{ height: (to - from) * step }} />
  )
  for (const index of made) {
    if (index > next) rows.push(gap(next, index))
    rows.push(children(items[index]!))
    next = index + 1
  }
  if (count > next) rows.push(gap(next, count))
  return <>{rows}</>
}

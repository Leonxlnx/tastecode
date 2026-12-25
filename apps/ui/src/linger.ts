import { useEffect, useRef, useState } from 'react'
import { reducedMotion } from './pages/motion'

/**
 * What has just gone, kept drawn until its way out is over: the one helper for exits. Give it
 * what is there now; it gives back the same, with what left in the last `ms` still among it at
 * its old place, marked `gone` (style that with the exit, and make it `inert`). Something that
 * comes back while it leaves is the same element again, so quick opening and closing never
 * sticks. With reduced motion, or in a window nobody sees, a thing that goes is gone at once.
 *
 * A gone item is as it last was. The items are kept values (strings, objects held in a state), not
 * ones made anew on every render: a changed item is taken in at once, by another render.
 */
export type Lingering<T> = { key: string; item: T; gone: boolean }

const still = () => document.hidden || reducedMotion()

export function useLinger<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  ms: number,
): Lingering<T>[] {
  const now = items.map((item) => ({ key: keyOf(item), item, gone: false }))
  const [drawn, setDrawn] = useState<Lingering<T>[]>(now)
  const next = merged(drawn, now)
  if (!same(drawn, next)) setDrawn(next)

  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const running = timers.current
    const gone = new Set(drawn.filter((one) => one.gone).map((one) => one.key))
    for (const [key, timer] of running) {
      if (gone.has(key)) continue
      clearTimeout(timer)
      running.delete(key)
    }
    for (const key of gone) {
      if (running.has(key)) continue
      const drop = () => {
        running.delete(key)
        setDrawn((was) => was.filter((one) => one.key !== key || !one.gone))
      }
      running.set(key, setTimeout(drop, ms))
    }
  }, [drawn, ms])
  useEffect(() => {
    const running = timers.current
    return () => {
      for (const timer of running.values()) clearTimeout(timer)
      running.clear()
    }
  }, [])
  return next
}

/** What is there now, in its order, with each gone one after what stood before it. */
export function merged<T>(
  drawn: readonly Lingering<T>[],
  now: readonly Lingering<T>[],
): Lingering<T>[] {
  const here = new Set(now.map((one) => one.key))
  const left = drawn.filter((one) => !here.has(one.key))
  if (left.length === 0 || still()) return [...now]
  const next = [...now]
  for (const one of left) {
    const at = drawn.indexOf(one)
    const before = at > 0 ? next.findIndex((other) => other.key === drawn[at - 1]!.key) : -1
    next.splice(before + 1, 0, { ...one, gone: true })
  }
  return next
}

const same = <T>(a: readonly Lingering<T>[], b: readonly Lingering<T>[]) =>
  a.length === b.length &&
  a.every((one, at) => {
    const other = b[at]!
    return one.key === other.key && one.gone === other.gone && Object.is(one.item, other.item)
  })

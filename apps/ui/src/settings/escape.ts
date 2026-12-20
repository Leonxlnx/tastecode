/**
 * Escape in Settings closes the innermost thing open first (a Remove confirmation, an add
 * form), and Settings itself only when nothing of its own is open. Each such thing registers
 * while it's open; Settings asks `closeInnermost` before it closes.
 */
import { useEffect, useRef } from 'react'

const open: Array<() => void> = []

/** While `on`, Escape runs `close` (the latest one given) instead of closing Settings. */
export function useEscapeCloses(on: boolean, close: () => void): void {
  const latest = useRef(close)
  useEffect(() => {
    latest.current = close
  })
  useEffect(() => {
    if (!on) return
    const one = () => latest.current()
    open.push(one)
    return () => {
      const at = open.lastIndexOf(one)
      if (at >= 0) open.splice(at, 1)
    }
  }, [on])
}

/** Closes the innermost open thing; false when there is none. */
export function closeInnermost(): boolean {
  const last = open.at(-1)
  if (!last) return false
  last()
  return true
}

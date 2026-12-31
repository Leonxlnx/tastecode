/**
 * Escape in Settings closes the innermost thing open first (a Remove confirmation, an add
 * form), and Settings itself only when nothing of its own is open. Each such thing registers
 * while it's open; Settings asks `closeInnermost` before it closes. However it closes, the keyboard
 * goes back to the button that opened it, where it would be on nothing else.
 */
import { useEffect, useRef } from 'react'
import { reachable } from '../pages/focusReturn'

const open: Array<() => void> = []
/** The forms that are asked before they close, and how many things were open as each came up. */
const asks: Array<{ ask: () => boolean; under: number }> = []

/** While `on`, Escape runs `close` (the latest one given) instead of closing Settings. */
export function useEscapeCloses(on: boolean, close: () => void): void {
  const latest = useRef(close)
  /** What had the keyboard as it opened. */
  const opener = useRef<Element | null>(null)
  useEffect(() => {
    latest.current = close
  })
  useEffect(() => {
    if (!on) return
    // One that only waited for an answer is open still, with the keyboard in its own form.
    const from = document.activeElement
    if (!from?.closest('form')) opener.current = from
    const one = () => latest.current()
    open.push(one)
    return () => {
      const at = open.lastIndexOf(one)
      if (at >= 0) open.splice(at, 1)
      // A form that closes is inert at once, and the browser lets go of its field a moment later.
      if (reachable(document.activeElement) || !reachable(opener.current)) return
      opener.current.focus({ preventScroll: true })
      opener.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [on])
}

/** For what words are written in: `ask` is called before Escape closes it, wherever the keyboard is,
    and says whether it took the key for itself (Form.tsx). */
export function useAsksFirst(ask: () => boolean): void {
  const latest = useRef(ask)
  useEffect(() => {
    latest.current = ask
  })
  useEffect(() => {
    const one = { ask: () => latest.current(), under: open.length }
    asks.push(one)
    return () => void asks.splice(asks.indexOf(one), 1)
  }, [])
}

/** Closes the innermost open thing; false when there is none. */
export function closeInnermost(): boolean {
  // Its page opens one thing for a form. What was opened after that lies over it, and closes first.
  if (asks.some(({ ask, under }) => open.length <= under + 1 && ask())) return true
  const last = open.at(-1)
  if (!last) return false
  last()
  return true
}

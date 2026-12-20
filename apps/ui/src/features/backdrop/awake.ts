import { useEffect, useState } from 'react'

/** A moving backdrop comes to rest after this long without the pointer or a key. */
export const REST_AFTER_MS = 20_000

/**
 * Whether a moving backdrop may move now: the window is shown and focused, someone touched it in
 * the last 20 s, and reduced motion is off. Listeners only, no timer loop: one timeout re-armed
 * by activity at most once a second.
 */
export function useBackdropAwake(enabled: boolean): boolean {
  const [awake, setAwake] = useState(false)
  useEffect(() => {
    if (!enabled) {
      setAwake(false)
      return
    }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let rest: ReturnType<typeof setTimeout> | undefined
    let last = 0
    const shown = () =>
      document.visibilityState === 'visible' && document.hasFocus() && !reduced.matches
    const wake = () => {
      const now = Date.now()
      if (now - last < 1000 && rest) return
      last = now
      clearTimeout(rest)
      const ok = shown()
      setAwake(ok)
      if (ok) rest = setTimeout(() => setAwake(false), REST_AFTER_MS)
    }
    const sleep = () => {
      clearTimeout(rest)
      rest = undefined
      setAwake(false)
    }
    const visibility = () => (document.visibilityState === 'visible' ? wake() : sleep())
    wake()
    addEventListener('pointermove', wake, { passive: true })
    addEventListener('pointerdown', wake, { passive: true })
    addEventListener('keydown', wake)
    addEventListener('focus', wake)
    addEventListener('blur', sleep)
    document.addEventListener('visibilitychange', visibility)
    reduced.addEventListener('change', wake)
    return () => {
      clearTimeout(rest)
      removeEventListener('pointermove', wake)
      removeEventListener('pointerdown', wake)
      removeEventListener('keydown', wake)
      removeEventListener('focus', wake)
      removeEventListener('blur', sleep)
      document.removeEventListener('visibilitychange', visibility)
      reduced.removeEventListener('change', wake)
    }
  }, [enabled])
  return awake
}

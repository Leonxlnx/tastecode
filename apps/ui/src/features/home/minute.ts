import { useEffect, useState } from 'react'

/** The time to the minute, told as each one begins. */
export function useMinute(on = true): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!on) return
    let timer = 0
    const next = () => {
      const at = new Date()
      setNow(at)
      timer = window.setTimeout(next, 60_000 - (at.getTime() % 60_000) + 20)
    }
    next()
    // A computer that slept wakes with an old time.
    const onSight = () => {
      if (document.visibilityState !== 'visible') return
      clearTimeout(timer)
      next()
    }
    document.addEventListener('visibilitychange', onSight)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onSight)
    }
  }, [on])
  return now
}

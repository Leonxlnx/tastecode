/**
 * What the system does with the app's notifications, for whoever shows it: read as it comes up and
 * each time the window comes back to the front, which it does from the system's own page. Never on
 * a timer.
 */
import type { NotificationState } from '@yolren/contracts'
import { useCallback, useEffect, useState } from 'react'
import { onFront } from './front'
import { notificationState, testNotification, type SentNote } from './system'
import { solvedBy } from './tell'

export function useHeldBack() {
  const [state, setState] = useState<NotificationState>('unknown')
  const [tried, setTried] = useState<SentNote | null>(null)
  useEffect(() => {
    let live = true
    const ask = () =>
      void notificationState(true).then((now) => {
        solvedBy(now)
        if (!live) return
        setState(now)
        // What was said of the test is about how it was then.
        setTried((was) => (was && was.state !== now ? null : was))
      })
    ask()
    const stop = onFront(ask)
    return () => {
      live = false
      stop()
    }
  }, [])
  const send = useCallback(async () => {
    setTried(null)
    const now = await testNotification()
    setState(now.state)
    setTried(now)
  }, [])
  return { state, tried, send, forget: useCallback(() => setTried(null), []) }
}

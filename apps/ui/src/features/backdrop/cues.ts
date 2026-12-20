import { useEffect, useRef } from 'react'
import { workingCount } from '../../attention'
import { useChats } from '../../chat/store'
import { cueGround } from './ground-gl'

/**
 * The wallpaper answers the app: when an agent starts working (a message was just sent) a wave of
 * light runs out through the bands and a calm glow stays while any agent works; when the last one
 * finishes it settles. Read from the chat list (its changes, never a streamed delta).
 */
export function useGroundCues(on: boolean) {
  const working = workingCount(useChats()) > 0
  const was = useRef<boolean | null>(null)
  useEffect(() => {
    if (!on) {
      was.current = null
      return
    }
    if (was.current === null) {
      if (working) cueGround('work')
    } else if (working !== was.current) {
      if (working) cueGround('pulse')
      cueGround(working ? 'work' : 'rest')
    }
    was.current = working
  }, [on, working])
}

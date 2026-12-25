/**
 * A chat as the page that draws it reads it. Out of sight while its agent works, the page keeps
 * what it last drew: every batch of the answer drew its rows, laid them out and ran the reveal
 * clock's frames in a tab nobody looked at, once for each such tab. The store goes on taking
 * everything in; back in front, or once the turn has ended, the page draws all of it in one go.
 */
import { useState } from 'react'
import { stalls } from './reveal-clock'
import { chatData, useChat } from './store'

type ChatData = ReturnType<typeof chatData>

function heldView() {
  let of = ''
  let last: ChatData | undefined
  let held = false
  return (id: string, shown: boolean, working: boolean): ChatData => {
    const now = chatData(id)
    // Only over a chat that is here: one still being read, or gone, is told at once.
    if (!shown && working && of === id && last?.loaded && now.loaded) {
      held = true
      return last
    }
    // What came meanwhile shows at once, as after a stall: it is no text that just arrived.
    // Not for a turn that ended out of sight: the clock is shared with the chat in front.
    if (shown && held && of === id && last !== now) stalls.at = performance.now()
    held = false
    of = id
    last = now
    return now
  }
}

export function useHeldChat(id: string, shown: boolean, working: boolean): ChatData {
  const [read] = useState(heldView)
  return useChat(id, () => read(id, shown, working), shown || !working)
}

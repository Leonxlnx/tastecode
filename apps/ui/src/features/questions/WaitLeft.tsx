/**
 * What is left of the time an open question may stand unanswered (`ChatSetup.wait`), for its card.
 * The server keeps the time, so it is asked: as the question shows, when the chat's choice
 * changes, and now and then while it stands, since another window or a phone can change it or be
 * the one it is answered from. Being on the question (picking, typing, the pointer over it)
 * starts the time over there.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useChatInfo } from '../../chat/store'
import { host, request } from '../../host'
import { Tip } from '../../Tip'
import { clock } from './wait'
import { WaitRing } from './WaitRing'

const AGAIN_MS = 15_000
/** The server is told that the person is on it at most this often. */
const HOLD_MS = 3000
/** An answer this close to what is shown is the same time, a little later on the wire. */
const SAME_MS = 1200

export type Left = { ends: number; ofMs: number }

export function useQuestionWait(chat: string, item: string, open: boolean) {
  const [left, setLeft] = useState<Left | null>(null)
  const setup = useChatInfo(chat)?.setup
  const on = open && host.engine
  const held = useRef(-Infinity)
  const newest = useRef(0)

  const ask = useCallback(
    (hold: boolean) => {
      const nth = ++newest.current
      void request(
        (id) => ({ type: 'chat.questionWait', id, chat, item, ...(hold ? { hold } : {}) }),
        'chat.questionWait',
      ).then(({ wait }) => {
        if (nth !== newest.current) return
        const next = wait && { ends: performance.now() + wait.leftMs, ofMs: wait.ofMs }
        setLeft((was) =>
          was && next && was.ofMs === next.ofMs && Math.abs(was.ends - next.ends) < SAME_MS
            ? was
            : next,
        )
      })
    },
    [chat, item],
  )

  const wait = setup?.wait ?? null
  const asks = setup?.questions !== false
  useEffect(() => {
    if (!on) return
    ask(false)
    // The chat's own choice shows here before the server has it.
    const soon = window.setTimeout(() => ask(false), 600)
    const again = window.setInterval(() => ask(false), AGAIN_MS)
    return () => {
      newest.current++
      window.clearTimeout(soon)
      window.clearInterval(again)
    }
  }, [on, ask, wait, asks])

  const hold = () => {
    if (!on || !left) return
    const now = performance.now()
    if (now - held.current < HOLD_MS) return
    held.current = now
    ask(true)
  }
  return { left: on ? left : null, hold }
}

export function WaitLeft({ left }: { left: Left }) {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    setNow(performance.now())
    const timer = window.setInterval(() => setNow(performance.now()), 1000)
    return () => window.clearInterval(timer)
  }, [left])
  const ms = Math.max(0, left.ends - now)
  return (
    <span className="f-wait-left yl-tipped" role="timer" aria-label={`${clock(ms)} left to answer`}>
      <WaitRing share={ms / left.ofMs} />
      {clock(ms)}
      <Tip label="With no answer by then, the agent decides and carries on" above wide />
    </span>
  )
}

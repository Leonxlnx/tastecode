/** The answer to a chat that waits, given right on its band: Allow or Deny. */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { answerWaiting } from '../../chat/store'
import { ANSWER_WORDS } from './words'

/** A button's width and the space between two (styles/features/home.css has the same). */
export const ACT = 76
export const ACTS_GAP = 8
/** What was asked stands there this long before it can be answered: the pointer may have been on its
    way to the ask before it, in the same place. */
export const READ_MS = 500
/** An answer that has changed nothing after this long can be given again. */
const SENT_MS = 6000

/**
 * Only for an ask whose whole text is on the band (`ChatWaiting.whole`). Not among the arrow keys'
 * stops, and no key on the band itself answers: allowing is always its own button. Give it the
 * request's id as its key, so that every ask is answered by its own.
 */
export function Answer({
  chat,
  ask,
  onOpen,
  style,
}: {
  chat: string
  ask: string
  /** They stand under what is asked, not at the end of its line: there is room for a way into the
      chat too, for whoever wants to read more first. */
  onOpen?: (another: boolean) => void
  style: CSSProperties
}) {
  const since = useRef(Infinity)
  const timer = useRef(0)
  const [sent, setSent] = useState(false)
  useEffect(() => {
    since.current = performance.now()
    return () => clearTimeout(timer.current)
  }, [])
  const answer = (allow: boolean) => {
    if (sent || performance.now() - since.current < READ_MS) return
    setSent(true)
    timer.current = window.setTimeout(() => setSent(false), SENT_MS)
    answerWaiting(chat, ask, allow)
  }
  return (
    <div
      className="f-home__acts"
      style={style}
      data-under={onOpen ? '' : undefined}
      data-sent={sent || undefined}
    >
      <button
        type="button"
        className="f-home__act"
        data-fill=""
        aria-disabled={sent || undefined}
        onClick={() => answer(true)}
      >
        {ANSWER_WORDS.allow}
      </button>
      <button
        type="button"
        className="f-home__act"
        aria-disabled={sent || undefined}
        onClick={() => answer(false)}
      >
        {ANSWER_WORDS.deny}
      </button>
      {onOpen && (
        <button
          type="button"
          className="f-home__act"
          data-quiet=""
          onClick={(e) => onOpen(e.ctrlKey || e.metaKey)}
        >
          {ANSWER_WORDS.chat}
        </button>
      )}
    </div>
  )
}

/** Where the ask cannot be answered on the band: the band opens its chat, and says so. */
export const OpenIt = ({ under = false, style }: { under?: boolean; style: CSSProperties }) => (
  <span className="f-home__acts" style={style} data-under={under || undefined} aria-hidden>
    <span className="f-home__act" data-fill="">
      {under ? ANSWER_WORDS.chat : ANSWER_WORDS.open}
    </span>
  </span>
)

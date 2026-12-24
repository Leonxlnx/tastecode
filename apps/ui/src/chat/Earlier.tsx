/**
 * A long turn under way: what it did before its newest two stretches is one line over them,
 * "Earlier work · 22 steps", that opens to it (rows.ts says which rows those are). A stretch that
 * leaves folds up in front of the reader, as a finished turn's work does; scrolled up from the
 * end, you read on: nothing folds until the view is back there.
 */
import { useEffect, useState, type ReactElement, type RefObject } from 'react'
import { ChevronIcon } from '../pages/NavIcons'
import { gliding, readFrom } from './follow'
import { Fold, GATHER_WAIT_MS, READING_MS, StepFold, useOpen } from './items'
import { stepsSaid } from './words'

/** What folds up is gone by then (desktop.css `.yl-acc`). */
const GONE_MS = 300
/** While the view glides to its end, how often it looks whether it has come to rest. */
const REST_MS = 50

/**
 * Where the newest stretches of the chat's newest turn begin for the reader (`sight`, the item
 * they begin with, once the view rests at its end). A chat that is opened has it at once
 * (`ready`: its items are here).
 */
export function useSight(
  chat: string,
  sight: string | undefined,
  ready: boolean,
  column: RefObject<HTMLElement | null>,
): string | undefined {
  const [held, setHeld] = useState<{ chat: string; sight: string | undefined } | null>(null)
  if (ready && held?.chat !== chat) setHeld({ chat, sight })
  const mine = held?.chat === chat
  const stale = mine && held.sight !== sight
  useEffect(() => {
    if (!stale) return
    const since = performance.now()
    const look = () => {
      const col = column.current
      if (col && readFrom(col)) timer = setTimeout(look, READING_MS)
      else if (gliding() && performance.now() - since < GATHER_WAIT_MS)
        timer = setTimeout(look, REST_MS)
      else setHeld({ chat, sight })
    }
    let timer = setTimeout(look, 0)
    return () => clearTimeout(timer)
  }, [chat, sight, stale, column])
  return mine ? held.sight : undefined
}

/** How many of each line's rows have folded: one drawn again later is simply folded. */
const gone = new Map<string, number>()

export function Earlier({
  id,
  steps,
  gather,
  stood,
  children,
}: {
  id: string
  /** How many steps those rows took. */
  steps: number
  /** Its first rows leave in front of the reader (else they had when the chat was opened). */
  gather: boolean
  /** The same rows as they stood in the column: those that leave now are drawn so. */
  stood: ReactElement[]
  children: ReactElement[]
}) {
  const [opened, setOpened] = useOpen(id)
  const count = children.length
  const [folded, setFolded] = useState(() => (gather ? (gone.get(id) ?? 0) : count))
  const [shut, setShut] = useState(false)
  useEffect(() => {
    if (count === folded) return
    // Two frames: what leaves is painted once where it now is, then folds.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setShut(true))
    })
    const timer = setTimeout(() => {
      gone.set(id, count)
      setFolded(count)
      setShut(false)
    }, GONE_MS)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [id, count, folded])
  return (
    <div className="yl-work" data-open={opened || undefined}>
      {/* Comes as the first rows go: what is under them only ever moves up. */}
      <StepFold open={opened || shut || folded > 0}>
        <button
          className="yl-tl__row yl-hov yl-steps__sum yl-work__head"
          aria-expanded={opened}
          onClick={() => setOpened(!opened)}
        >
          <span className="yl-tl__icon">
            <ChevronIcon className="yl-tl__chev" size={14} />
          </span>
          <span className="yl-tl__detail">Earlier work · {stepsSaid(steps)}</span>
        </button>
      </StepFold>
      <Fold id={id} open={opened}>
        <div className="yl-work__body">{children}</div>
      </Fold>
      {!opened && folded < count && (
        <StepFold open={!shut}>
          <div className="yl-work__stood">{stood.slice(folded)}</div>
        </StepFold>
      )}
    </div>
  )
}

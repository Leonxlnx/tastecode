/**
 * A long turn under way: what it did before its newest stretch is one line over that,
 * "Earlier · 22 steps", that opens to it (rows.ts says which rows those are). A stretch that
 * leaves folds up in front of the reader, as a finished turn's work does; scrolled up from the
 * end, you read on: nothing folds until the view is back there. Nor does it while text you marked
 * or a step you opened there is in sight.
 */
import { useEffect, useState, type ReactElement, type RefObject } from 'react'
import { ChevronIcon } from '../pages/NavIcons'
import { gliding, inHand, readFrom } from './follow'
import { Fold, GATHER_WAIT_MS, READING_MS, StepFold, useOpen } from './items'
import { stepsSaid } from './words'

/** What folds up is gone by then (desktop.css `.yl-acc`). */
const GONE_MS = 300
/** While the view glides to its end, how often it looks whether it has come to rest. */
const REST_MS = 50

/**
 * Where the newest stretch of the chat's newest turn begins for the reader (`sight`, the item it
 * begins with, once the view rests at its end). A chat that is opened has it at once
 * (`ready`: its items are here). `moved`: it has moved on since, so what left stood there before.
 */
export function useSight(
  chat: string,
  sight: string | undefined,
  ready: boolean,
  column: RefObject<HTMLElement | null>,
): { sight: string | undefined; moved: boolean } {
  const [held, setHeld] = useState<{
    chat: string
    sight: string | undefined
    moved: boolean
  } | null>(null)
  if (ready && held?.chat !== chat) setHeld({ chat, sight, moved: false })
  const mine = held?.chat === chat
  const stale = mine && held.sight !== sight
  useEffect(() => {
    if (!stale) return
    const since = performance.now()
    const look = () => {
      const col = column.current
      if (col && (readFrom(col) || inHand(col))) timer = setTimeout(look, READING_MS)
      else if (gliding() && performance.now() - since < GATHER_WAIT_MS)
        timer = setTimeout(look, REST_MS)
      else setHeld({ chat, sight, moved: true })
    }
    let timer = setTimeout(look, 0)
    return () => clearTimeout(timer)
  }, [chat, sight, stale, column])
  return mine ? held : NOWHERE
}
const NOWHERE = { sight: undefined, moved: false }

/** The newest of each line's rows that has folded: one drawn again later is simply folded. */
const gone = new Map<string, string>()

/** How many of a line's rows are gone, the newest of them being `folded`. Not counted: a long
    chat's earlier rows go in before those that are here (an older page of it). */
function goneOf(stood: ReactElement[], folded: string | null) {
  if (folded === null) return 0
  const at = stood.findIndex((row) => row.key === folded)
  return at < 0 ? stood.length : at + 1
}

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
  /** The same rows, each by its key, as they stood in the column: those that leave now are drawn so. */
  stood: ReactElement[]
  children: ReactElement[]
}) {
  const [opened, setOpened] = useOpen(id)
  const newest = stood.at(-1)?.key ?? null
  const [last, setLast] = useState(() => (gather ? (gone.get(id) ?? null) : newest))
  const folded = goneOf(stood, last)
  const [shut, setShut] = useState(false)
  useEffect(() => {
    if (newest === null || newest === last) return
    // Two frames: what leaves is painted once where it now is, then folds.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setShut(true))
    })
    const timer = setTimeout(() => {
      gone.set(id, newest)
      setLast(newest)
      setShut(false)
    }, GONE_MS)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [id, newest, last])
  return (
    <div className="yl-work" data-open={opened || undefined}>
      {/* Comes as the first rows go: what is under them only ever moves up. */}
      <StepFold open={opened || shut || folded > 0}>
        <button
          className="yl-tl__row yl-steps__sum yl-work__head"
          aria-expanded={opened}
          onClick={() => setOpened(!opened)}
        >
          <span className="yl-tl__detail">Earlier · {stepsSaid(steps)}</span>
          <ChevronIcon className="yl-tl__chev" size={14} />
        </button>
      </StepFold>
      <Fold id={id} open={opened}>
        <div className="yl-work__body">{children}</div>
      </Fold>
      {!opened && folded < stood.length && (
        <StepFold open={!shut}>
          <div className="yl-work__stood">{stood.slice(folded)}</div>
        </StepFold>
      )}
    </div>
  )
}

/**
 * A message sent in the first seconds after start, before the agents have all answered (the
 * first full roster, agents.ts): the box doesn't know its agent yet and can't send. Instead of
 * doing nothing (QA round 8, bug 3), the message is held and goes as soon as the box can send
 * it. A hold ends without sending when the box changes first (the words are no longer the
 * ones sent) or when the roster is in and the box still can't send (it says why, as before).
 * When the app's server couldn't start (`failed`) nothing is held: the words stay in the box,
 * and `unsent` says so while the server is down and they stay the same.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Part } from '../../message'
import { filesComing, wordsOfBox } from '../drafts/kept'

const keyOf = (parts: readonly Part[]) => JSON.stringify(parts)

export function useHeldSend(at: {
  parts: readonly Part[]
  /** The box can send what it holds now. */
  ready: boolean
  /** The first full roster is in: what can't be sent now isn't held. */
  settled: boolean
  form: RefObject<HTMLFormElement | null>
  /** The app's server couldn't start: nothing sent now would go. */
  failed?: boolean
}): { hold: (sent: readonly Part[]) => void; unsent: boolean } {
  const { parts, ready, settled, form, failed = false } = at
  // The words that were sent (as `keyOf` has them), while they wait.
  const [held, setHeld] = useState<string | null>(null)
  // The words that were sent while the server couldn't start, while they stay.
  const [unsent, setUnsent] = useState<string | null>(null)
  const now = keyOf(parts)

  useEffect(() => {
    if (unsent !== null && unsent !== now) setUnsent(null)
  }, [unsent, now])

  useEffect(() => {
    if (held === null) return
    if (failed) {
      setHeld(null)
      if (held === keyOf(parts)) setUnsent(held)
      return
    }
    if (held !== keyOf(parts) || (settled && !ready)) setHeld(null)
    else if (ready) {
      setHeld(null)
      form.current?.requestSubmit()
    }
  }, [held, parts, ready, settled, form, failed])

  return {
    /** `sent`: what the box held as it was sent, which may not be drawn yet. */
    hold: (sent) => {
      if (sent.length === 0) return
      if (failed) setUnsent(keyOf(sent))
      else if (!settled) setHeld(keyOf(sent))
    },
    // Only while the server is down: once it is back the words can simply be sent.
    unsent: failed && unsent !== null && unsent === now,
  }
}

/** How long a send waits for the files of a kept draft before the box says so. */
export const FILES_WAIT_MS = 10_000

type Waiting = { arrival: Promise<boolean>; words: string; again: () => void; late: boolean }

/**
 * A message sent before the files of its kept draft are back in the box (features/drafts): it would
 * go without them, and nothing would say so. It waits for them instead, and is sent `again` once
 * they are in, unless its words change first. Files that take too long are said to (`say`), and
 * then the next send goes without them. The answer: whether this send waits.
 */
export function useFilesFirst(say: (late: boolean) => void) {
  const waiting = useRef<Waiting | null>(null)
  return (box: HTMLElement, again: () => void): boolean => {
    const arrival = filesComing(box)
    if (!arrival) return false
    // Not what is after the last word: a line break counts only once a file follows it (partsOf).
    const words = () => wordsOfBox(box).trimEnd()
    const was = waiting.current
    if (was?.arrival === arrival) {
      if (was.late) return false
      // Sent once more while it waits, perhaps with other words: these are the ones.
      Object.assign(was, { words: words(), again })
      return true
    }
    const wait: Waiting = { arrival, words: words(), again, late: false }
    waiting.current = wait
    const timer = setTimeout(() => {
      wait.late = true
      say(true)
    }, FILES_WAIT_MS)
    void arrival.then((there) => {
      clearTimeout(timer)
      say(false)
      if (there && !wait.late && words() === wait.words) wait.again()
    })
    return true
  }
}

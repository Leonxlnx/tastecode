/**
 * A message sent in the first seconds after start, before the agents have all answered (the
 * first full roster, agents.ts): the box doesn't know its agent yet and can't send. Instead of
 * doing nothing (QA round 8, bug 3), the message is held and goes as soon as the box can send
 * it. A hold ends without sending when the box changes first (the words are no longer the
 * ones sent) or when the roster is in and the box still can't send (it says why, as before).
 * When the app's server couldn't start (`failed`) nothing is held: the words stay in the box,
 * and `unsent` says so while the server is down and they stay the same.
 */
import { useEffect, useState, type RefObject } from 'react'
import type { Part } from '../../message'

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

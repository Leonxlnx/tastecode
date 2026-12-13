/**
 * A message sent in the first seconds after start, before the agents have all answered (the
 * first full roster, agents.ts): the box doesn't know its agent yet and can't send. Instead of
 * doing nothing (QA round 8, bug 3), the message is held and goes as soon as the box can send
 * it. A hold ends without sending when the box changes first (the words are no longer the
 * ones sent) or when the roster is in and the box still can't send (it says why, as before).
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
}): () => void {
  const { parts, ready, settled, form } = at
  // The words that were sent (as `keyOf` has them), while they wait.
  const [held, setHeld] = useState<string | null>(null)

  useEffect(() => {
    if (held === null) return
    if (held !== keyOf(parts) || (settled && !ready)) setHeld(null)
    else if (ready) {
      setHeld(null)
      form.current?.requestSubmit()
    }
  }, [held, parts, ready, settled, form])

  return () => {
    if (!settled && parts.length > 0) setHeld(keyOf(parts))
  }
}

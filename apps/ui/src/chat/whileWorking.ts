/**
 * What the chat box says about a message written while the agent works (Composer.tsx): the
 * empty box, and send under the pointer. The words of the waiting message's own row
 * (chat/Queued.tsx) and of the setting (Settings, "While the agent works").
 */
import type { WhileWorking } from './store'

const MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

/** Sends into the running turn, where the agent takes that. */
export const STEER_KEYS = MAC ? '⌘↵' : 'Ctrl ↵'

export function whileWorkingWords(how: WhileWorking, canSteer: boolean) {
  if (how === 'now')
    return { ask: 'Your message stops this turn', send: 'Stops this turn and goes now' }
  const waits = { ask: 'Your message goes after this turn', send: 'Goes when this turn ends' }
  if (!canSteer) return waits
  const now = `${STEER_KEYS} sends it now`
  return { ask: `${waits.ask}, ${now}`, send: `${waits.send}, ${now}` }
}

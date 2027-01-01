/**
 * An agent calls its person (`ping_user`, apps/server/src/pings.ts): a note named by its chat, where
 * any other news of the chat goes, and a word back about what became of it. The server holds to
 * how often; here it is what the person chose, and where they are.
 */
import type { PingOutcome, PingWhy } from '@harness/contracts'
import { chatWatched, pinged, toldChats, unpinged } from '../../chat/store'
import { isMuted } from '../sidebar/muted'
import { chatOfThread } from '../fleet/WorkflowThread'
import { notifyAbout } from './choices'
import type { SentNote } from './system'
import { noteOf, sendUrgent } from './tell'

/** What came of one the system was given, as the agent is told it. */
export function outcomeOf({ sent, state, waits }: SentNote): PingOutcome {
  if (waits) return 'waiting'
  if (state === 'app-off' || state === 'all-off' || state === 'unasked') return 'blocked'
  if (!sent) return 'failed'
  if (state === 'quiet' || state === 'list-only') return 'listed'
  return state === 'unknown' ? 'sent' : 'shown'
}

/** What is only ready counts as news of a chat that is done for whoever wants to hear of those. */
const wanted = (why: PingWhy) => notifyAbout().needs || (why === 'ready' && notifyAbout().done)

export async function ping(
  thread: string,
  { text, why }: { text: string; why: PingWhy },
): Promise<PingOutcome> {
  const chat = chatOfThread(thread, toldChats())
  if (!chat) return 'failed'
  if (chatWatched(chat.id)) return 'watching'
  if (!wanted(why)) return 'off'
  if (isMuted(chat.id)) return 'muted'
  // Before it is out: the turn can end meanwhile, and its end would take the ping's place.
  pinged(chat.id)
  const body = why === 'needs' ? `Needs you: ${text}` : text
  const came = await sendUrgent({ ...noteOf(chat), kind: why === 'needs' ? 'needs' : 'ping', body })
  const outcome = came === 'here' ? 'window' : outcomeOf(came)
  if (outcome === 'failed' || outcome === 'blocked') unpinged(chat.id)
  return outcome
}

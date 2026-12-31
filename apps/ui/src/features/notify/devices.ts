/**
 * A step between devices that needs a yes or a no here (features/fleet) is told as a chat's ask
 * is: another device's comes while nobody at this one started anything. One note for all of them,
 * taken back once none is left; pressed it opens the page Waiting.
 */
import type { FleetJob } from '@harness/contracts'
import { chatWatched, currentChat } from '../../chat/store'
import { fleetNow, onFleet } from '../fleet/store'
import { threadOfChat } from '../fleet/WorkflowThread'
import { fleetAsks } from '../waiting/items'
import { WAITING_TAG } from './places'
import { tellNote, untell } from './tell'

/** The device among one's own that is this computer. */
const LOCAL = 'local'

const wordsOf = (job: FleetJob): string => {
  if (job.direction === 'incoming') return `Needs you: let ${job.peerName} run this here?`
  return job.peerId === LOCAL
    ? 'Needs you: run this here?'
    : `Needs you: send this to ${job.peerName}?`
}

/** One's own step asks in its chat as well: it is seen there. */
function inSight(job: FleetJob): boolean {
  const chat = currentChat()
  return (
    job.direction === 'outgoing' &&
    chat !== null &&
    chatWatched(chat) &&
    threadOfChat(chat) === job.threadId
  )
}

export function startDeviceNews() {
  let known = false
  let asked = new Set<string>()
  onFleet(() => {
    const asks = fleetAsks(fleetNow())
    const fresh = asks.filter((job) => !asked.has(job.id) && !inSight(job)).at(-1)
    if (asks.length === 0 && asked.size > 0) untell(WAITING_TAG)
    asked = new Set(asks.map((job) => job.id))
    // What waited already as the app started stands on the page Waiting.
    if (known && fresh)
      tellNote({ tag: WAITING_TAG, kind: 'needs', title: fresh.name, body: wordsOf(fresh) })
    known = true
  })
}

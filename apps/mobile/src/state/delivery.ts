import type { Connection } from '../link/connection'
import { IndeterminateError } from '../link/errors'

export class UnconfirmedPrompt extends IndeterminateError {
  constructor() {
    super('Check the chat on your computer. Syntax could not confirm delivery.')
  }
}
export class MissingPrompt extends Error {
  constructor() {
    super('Your computer did not receive the message. Tap Send to try again.')
  }
}

// A queue read can wait for the next connection. The prompt itself must never do so.
export async function receipt(link: Connection, threadId: string, id: string) {
  const computer = link.pairing?.key
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const reply = await link.request('thread.queue', { threadId, checkSubmission: id })
      if (reply.items.some((item) => item.id === id)) return true
      if (reply.received !== undefined) return reply.received
      break
    } catch {
      if (!computer || link.pairing?.key !== computer) break
      const phase = link.status.get().phase
      if (phase !== 'connecting' && phase !== 'waiting') break
    }
  }
  throw new UnconfirmedPrompt()
}

// Only a positive receipt or a definite absence can settle a saved send. A
// transport failure leaves it on disk for the next connection.
export async function checkSaved(link: Connection, threadId: string, id: string) {
  const owner = link.pairing?.key
  const queue = await link.request('thread.queue', { threadId, checkSubmission: id })
  if (owner !== link.pairing?.key) throw Error('This draft belongs to another computer.')
  if (queue.items.some((item) => item.id === id)) return { received: true }
  if (queue.received !== undefined) return { received: queue.received }
  const page = await link.request('thread.history', {
    threadId,
    peek: true,
    page: { turnLimit: 12 },
  })
  const found = page.events.some(
    ({ event }) =>
      (event.type === 'item.started' || event.type === 'item.completed') &&
      event.item.id === id &&
      event.item.role === 'user',
  )
  return { received: found ? true : null }
}

type Attempt = { id: string; uncertain: boolean }
const byConnection = new WeakMap<Connection, Map<string, Attempt>>()
export function attempts(link: Connection) {
  let prompts = byConnection.get(link)
  if (!prompts) {
    prompts = new Map()
    byConnection.set(link, prompts)
  }
  return prompts
}

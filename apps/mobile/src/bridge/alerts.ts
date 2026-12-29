import type { ChatState, ChatView } from '../view/types'

type State = ReadonlyMap<string, ChatState>
type Kind = 'approval' | 'input' | 'failed' | 'finished'
type Chat = Pick<ChatView, 'id' | 'state' | 'archived' | 'wakeAt'>

function waiting(state: ChatState | undefined) {
  return state === 'approval' || state === 'input'
}

// Only compare complete inbox reads. Never put transcript data on this channel.
// A missing baseline means first connection, including after changing computers.
export function alertChanges(before: State | undefined, chats: readonly Chat[], visible?: string) {
  const next = new Map<string, ChatState>()
  const post: { id: string; kind: Kind }[] = []
  const remove: string[] = []
  let badge = 0
  for (const { id, state, archived, wakeAt } of chats) {
    if (archived || wakeAt != null || next.has(id)) continue
    next.set(id, state)
    if (waiting(state)) badge++
    const old = before?.get(id)
    if (!before || old === state) continue
    if (old) remove.push(id)
    if (id === visible) continue
    // A failed chat waits for the person too: the list keeps it under Needs You until it is seen.
    // One that comes into the list already failed, such as a restored one, failed some time ago.
    if (state === 'approval' || state === 'input' || (state === 'failed' && old)) {
      post.push({ id, kind: state })
    } else if (state === 'idle' && (old === 'working' || old === 'starting' || old === 'queued')) {
      // Resolving a request on the desktop alone is not a completion.
      post.push({ id, kind: 'finished' })
    }
  }
  before?.forEach((_, id) => {
    if (!next.has(id)) remove.push(id)
  })
  return { next, batch: { post, remove, badge, initial: !before } }
}

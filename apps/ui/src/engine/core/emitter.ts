/**
 * How the engine tells the window something: a moment after it's said, in the order said.
 * The desktop host answers over a MessagePort, so its answers never arrive inside the call
 * that asked; the window's stores send while they're in the middle of a change of their own
 * (chat/store.ts lists a new chat, then sends), and an answer delivered inside that call would
 * be applied to the state from before it.
 */
import type { HostMessage } from '@yolren/contracts'
import type { Emit } from './types'

export function createEmitter(): { emit: Emit; on(listener: Emit): () => void } {
  const listeners = new Set<Emit>()
  let waiting: HostMessage[] = []
  let asked = false
  const deliver = () => {
    asked = false
    const batch = waiting
    waiting = []
    for (const message of batch) {
      // One listener that throws mustn't keep the rest of what's waiting from the others.
      for (const listener of listeners) {
        try {
          listener(message)
        } catch (error) {
          console.error(error)
        }
      }
    }
  }
  return {
    emit(message) {
      waiting.push(message)
      if (asked) return
      asked = true
      queueMicrotask(deliver)
    },
    on(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

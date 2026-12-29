import type { ThreadView } from '../state/thread-model'
import type { ThreadMetaView } from '../view/types'

// Only the computer that asked for an undo receives the one-use token.
export const putBacks = new Map<string, { turnId: string; undo: string }>()
export const restores = new Map<string, string[]>()
export const turnWrites = new Set<string>()
const listeners = new Map<string, () => void>()
export function followTurn(id: string, update: () => void) {
  listeners.set(id, update)
  return () => {
    if (listeners.get(id) === update) listeners.delete(id)
  }
}
export function turnChanged(id: string) {
  listeners.get(id)?.()
}

export function turnAction(
  id: string,
  view: Pick<ThreadView, 'running' | 'latestTurn' | 'lastDiff' | 'turnStatus'>,
): ThreadMetaView['turnAction'] {
  const turnId = view.latestTurn
  if (
    !turnId ||
    !view.turnStatus[turnId] ||
    view.running ||
    restores.get(id)?.length ||
    view.lastDiff?.turnId !== turnId
  )
    return null
  const undone = !view.lastDiff.changed
  return {
    turnId,
    undone,
    putBack: undone && putBacks.get(id)?.turnId === turnId,
    busy: turnWrites.has(id),
  }
}

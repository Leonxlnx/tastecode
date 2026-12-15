/**
 * TasteCode's controls in the designer's chat, handed to his ChatView in one piece so his file
 * only says where each goes: a waiting message's controls and note (Queued.tsx), Restore
 * beside a message or a turn line and its card under it, and a turn's Undo (Restore.tsx).
 * Each is there only where the chat can do it (TasteCode's server, nothing running).
 */
import type { ReactNode } from 'react'
import type { ChatItem } from '@yolren/contracts'
import { host } from '../host'
import { QueuedActs, waitNote, waitsForYou, type Queue } from './Queued'
import { RestoreAct, RestoreCard, UndoChanges, type Points } from './Restore'

type Said = Extract<ChatItem, { kind: 'user' }>

export function chatflow({
  chat,
  working,
  queue,
  points,
}: {
  chat: string
  working: boolean
  queue: Queue
  points: Points
}) {
  return {
    /** Restore beside a message of yours (`what: 'message'`) or a turn's line. */
    more(row: string, what: 'message' | 'turn') {
      const point = working
        ? undefined
        : what === 'message'
          ? points.byItem.get(row)
          : points.byTurn.get(row)
      if (!point) return undefined
      return (hints: boolean) => (
        <RestoreAct chat={chat} row={row} point={point} what={what} hints={hints} />
      )
    },
    /** A waiting message's controls and note. */
    waits(item: Said) {
      if (!host.engine) return undefined
      return {
        acts: (hints: boolean) => (
          <QueuedActs chat={chat} item={item} queue={queue} hints={hints} />
        ),
        note: waitNote(!waitsForYou(working, queue)),
      }
    },
    /** Restore's card, under the row it was pressed on. */
    card(row: string): ReactNode {
      const asking = points.asking
      if (working || asking?.row !== row) return null
      return <RestoreCard key={`restore:${row}`} chat={chat} asking={asking} />
    },
    /** Undo on the files card of the turn whose changes can be undone. Not while a restore
        can be undone: two Undos of different reach, one over the other, read as one. */
    undo(turn: string): ReactNode {
      if (working || points.restored || (points.undo !== turn && points.undone !== turn))
        return undefined
      return <UndoChanges chat={chat} turn={turn} done={points.undone === turn} />
    },
  }
}

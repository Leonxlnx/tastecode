/**
 * TasteCode's controls in the designer's chat, handed to his ChatView in one piece so his file
 * only says where each goes: a waiting message's controls and note (Queued.tsx), Restore
 * beside a message or a turn line and its card under it, a turn's Undo (Restore.tsx), and
 * having its changes checked by another agent (Check.tsx).
 * Each is there only where the chat can do it (TasteCode's server, nothing running).
 */
import type { ReactNode } from 'react'
import type { ChatItem } from '@yolren/contracts'
import { host } from '../host'
import { CheckAct, CheckCards } from './Check'
import { changesOf, newestChangesOf, partsBefore } from './one-turn'
import { QueuedActs, waitNote, waitsForYou, type Queue } from './Queued'
import { RestoreAct, RestoreCard, UndoChanges, type Points } from './Restore'

type Said = Extract<ChatItem, { kind: 'user' }>
type Ended = Extract<ChatItem, { kind: 'turn' }>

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
  /** Restore beside a message of yours (`what: 'message'`) or a turn's line. */
  const more = (row: string, what: 'message' | 'turn', turn = row) => {
    const point = working
      ? undefined
      : what === 'message'
        ? points.byItem.get(row)
        : points.byTurn.get(turn)
    if (!point) return undefined
    return (hints: boolean) => (
      <RestoreAct chat={chat} row={row} point={point} what={what} hints={hints} />
    )
  }
  return {
    more,
    /** On a turn's line: having its changes checked, then Restore. */
    turn(item: Ended, agent: string | undefined) {
      // One that went on after a restart goes back to where its first part began (one-turn.ts).
      const restore = more(item.id, 'turn', partsBefore(item)[0])
      const part = changesOf(item)
      const checkable = host.engine && !working && item.files.length > 0
      if (!checkable || !part) return restore
      return (hints: boolean) => (
        <>
          <CheckAct chat={chat} turn={part} own={agent} hints={hints} />
          {restore?.(hints)}
        </>
      )
    },
    /** The checks of a turn, under its line. */
    checks(item: Ended, onSay: (text: string) => void) {
      if (!host.engine || item.files.length === 0) return undefined
      // Asked again, it is of the part that changed the files: the newest, where several did.
      const turn = { ...item, id: newestChangesOf(item).id }
      return <CheckCards chat={chat} turn={turn} busy={working} onSay={onSay} />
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
    undo(item: Ended): ReactNode {
      // It takes back what one part did, and the card lists what all of them did.
      const turn = changesOf(item)?.id
      if (!turn || working || points.restored || (points.undo !== turn && points.undone !== turn))
        return undefined
      return (
        <UndoChanges
          chat={chat}
          turn={turn}
          done={points.undone === turn}
          putBack={points.putBack === true}
        />
      )
    },
  }
}

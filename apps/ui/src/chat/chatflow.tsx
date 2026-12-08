/**
 * TasteCode's controls in the designer's chat, handed to his ChatView in one piece so his file
 * only says where each goes: a waiting message's controls and note (Queued.tsx). Each is there
 * only where the chat can do it (TasteCode's server).
 */
import type { ChatItem } from '@yolren/contracts'
import { host } from '../host'
import { QueuedActs, waitNote, type Queue } from './Queued'

type Said = Extract<ChatItem, { kind: 'user' }>

export function chatflow({ chat, working, queue }: { chat: string; working: boolean; queue: Queue }) {
  return {
    /** A waiting message's controls and note. */
    waits(item: Said) {
      if (!host.engine) return undefined
      return {
        acts: (hints: boolean) => (
          <QueuedActs chat={chat} item={item} queue={queue} hints={hints} />
        ),
        note: waitNote(working),
      }
    },
  }
}

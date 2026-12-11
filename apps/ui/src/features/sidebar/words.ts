/**
 * What a project's menu says before it removes the project or deletes its chats (in place,
 * in the menu: the classic client's dialogs' words, in Yolren's voice).
 */
import type { Chat } from '../../chats'

const chatsOf = (n: number) => (n === 1 ? 'chat' : `${n} chats`)

/** Removing a project from the sidebar keeps the folder and its chats; a running chat stops. */
export function removeDetail(chats: Chat[]): string {
  const kept =
    chats.length === 0
      ? 'The folder stays where it is.'
      : `The folder and its ${chatsOf(chats.length)} stay where they are. Open the folder again to bring ${chats.length === 1 ? 'it' : 'them'} back.`
  const running = chats.filter((chat) => chat.status === 'running' || chat.status === 'waiting')
  if (running.length === 0) return kept
  return `${kept} ${running.length === 1 ? 'Its running chat stops.' : `Its ${running.length} running chats stop.`}`
}

/** Deleting a project's chats: their messages go, the folder's files stay. */
export const deleteChatsDetail = (n: number) =>
  `${n === 1 ? 'Its chat goes, with its messages' : `All ${n} of its chats go, with their messages`}. The files in the folder stay as they are.`

/**
 * What a project's menu says before it removes the project or deletes its chats (in place,
 * in the menu: the classic client's dialogs' words, in Yolren's voice).
 */
import type { Chat } from '../../chats'

/** Removing a project from the sidebar keeps the folder and its chats; a running chat stops. */
export function removeDetail(chats: Chat[]): string {
  if (!chats.length) return 'Nothing is deleted. You can reopen the folder at any time.'
  const count = chats.length
  const saved = count === 1 ? 'your chat' : count === 2 ? 'both chats' : `all ${count} chats`
  const kept = `Nothing is deleted. Reopen the folder to see ${saved} again.`
  const active = chats.filter(
    (chat) => chat.status === 'running' || chat.status === 'waiting',
  ).length
  if (!active) return kept
  return `${kept}\n${active} active ${active === 1 ? 'chat' : 'chats'} will stop.`
}

/** Deleting a project's chats: their messages go, the folder's files stay. */
export const deleteChatsDetail = (n: number) =>
  `${n === 1 ? 'Its chat goes, with its messages' : `All ${n} of its chats go, with their messages`}. The files in the folder stay as they are.`

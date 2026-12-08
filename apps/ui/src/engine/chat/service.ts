/**
 * The `chat.*` messages (the sidebar's chats, a chat's items as they happen, sending,
 * stopping, answering), answered from TasteCode's server.
 */
import type {
  ChatClientMessage,
  Connection,
  Emit,
  Kept,
  ProjectsStore,
  RosterStore,
} from '../core/types'

export function createChatService(_deps: {
  connection: Connection
  projects: ProjectsStore
  roster: RosterStore
  emit: Emit
  kept: Kept
}): { handle(message: ChatClientMessage): void } {
  return { handle() {} }
}

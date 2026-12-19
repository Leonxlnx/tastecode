import type { ChatSummary } from '@yolren/contracts'

/** The folder a chat works in: its own checkout when it has one (a private worktree), else
    its project's folder, else the folder the server made for a chat with no project; null
    when it has none yet. Its files, changes, terminals and commits are there. */
export const chatFolder = (chat: Pick<ChatSummary, 'cwd' | 'work' | 'checkout'>): string | null =>
  chat.checkout || chat.cwd || chat.work || null

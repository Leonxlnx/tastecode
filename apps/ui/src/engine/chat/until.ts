/**
 * Working until a command passes (`chat.setUntil`, `chat.stopUntil`), on the server's
 * `thread.setUntil`: where it stands goes to the window with what's known of the chat
 * (`ChatInfo.until`), read when the chat is and told by the server since.
 */
import type { UntilClientMessage } from '@yolren/contracts'
import type { Connection } from '../core/types'
import type { ChatMirror } from './mirror'

/** Typed with nothing to run. */
const NO_COMMAND = 'Say which command has to pass, for example /until pnpm test.'

export type WithUntil = { thread: string | undefined; mirror: ChatMirror }

export function createUntil<C extends WithUntil>(deps: {
  request: Connection['request']
  on: Connection['on']
  threadOf: (ui: string) => string | undefined
  chatOf: (ui: string) => C | undefined
  byThread: (thread: string) => C | undefined
  /** Tells the window what changed in a chat. */
  tell: (chat: C) => void
  /** Says something in the chat. */
  note: (chat: C, text: string) => void
  why: (error: unknown) => string
}) {
  const { request, threadOf, chatOf, byThread, tell, note, why } = deps

  deps.on('thread.untilChanged', ({ threadId, until }) => {
    const chat = byThread(threadId)
    if (!chat) return
    chat.mirror.patchInfo({ until })
    tell(chat)
  })

  return {
    /** Reads where a chat stands, as it is opened or read again. */
    async read(chat: C): Promise<void> {
      if (!chat.thread) return
      try {
        const { until } = await request('thread.until', { threadId: chat.thread })
        if (!until && !chat.mirror.info.until) return
        chat.mirror.patchInfo({ until })
        tell(chat)
      } catch {
        // An older server has none, and without a connection the next read tells.
      }
    },
    handle(message: UntilClientMessage): void {
      const threadId = threadOf(message.chat)
      if (message.type === 'chat.stopUntil') {
        if (threadId) request('thread.stopUntil', { threadId }).catch(() => undefined)
        return
      }
      const chat = chatOf(message.chat)
      const say = (text: string) => chat && note(chat, text)
      const command = message.command.trim()
      if (!command) return void say(NO_COMMAND)
      if (!threadId) return void say(why(undefined))
      request('thread.setUntil', {
        threadId,
        command,
        ...(message.rounds ? { rounds: message.rounds } : {}),
      }).catch((error: unknown) => say(why(error)))
    },
  }
}

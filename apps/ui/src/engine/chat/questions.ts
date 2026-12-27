/**
 * What becomes of the agent's questions in a chat (`ChatSetup.questions` and `wait`), as the
 * server names it, and how long an open one has left.
 */
import type { ChatQuestionWaitMessage, ChatSetup } from '@yolren/contracts'
import type { QuestionSettings } from '../core/dev'
import type { Connection, Emit } from '../core/types'

/** What a change of setup says of them; undefined: nothing. */
export function questionsIn(
  change: Partial<ChatSetup> | undefined,
): Partial<QuestionSettings> | undefined {
  if (change?.questions === undefined && change?.wait === undefined) return undefined
  return {
    ...(change.questions === undefined ? {} : { ask: change.questions }),
    ...(change.wait === undefined ? {} : { waitMinutes: change.wait }),
  }
}

/** Answers `chat.questionWait`. One the server can't tell of (closed meanwhile, or a server from
    before this) shows no time. */
export async function answerWait(
  { request, emit }: { request: Connection['request']; emit: Emit },
  message: ChatQuestionWaitMessage,
  threadId: string | undefined,
  requestId: string | undefined,
): Promise<void> {
  const wait =
    threadId === undefined || requestId === undefined
      ? null
      : await request('thread.questionWait', {
          threadId,
          requestId,
          ...(message.hold ? { hold: true } : {}),
        }).then(
          (answer) => answer.wait,
          () => null,
        )
  emit({ type: 'chat.questionWait', id: message.id, wait })
}

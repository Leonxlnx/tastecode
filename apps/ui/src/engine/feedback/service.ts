/**
 * The window's `feedback.*` messages (the feedback sheet), answered from TasteCode's server:
 * whether this build can send feedback (`feedback.status`), the exact redacted text a draft
 * would send (`feedback.preview`), and the send itself (`feedback.submit`).
 *
 * It behaves as the classic client's feedback dialog did (apps/web `feedback-state.ts`,
 * `ui/FeedbackDialog.tsx`): the status is asked once per connection, again when the sheet
 * opens and after every send; a server that doesn't know feedback, or doesn't answer, reads as
 * "can't send" so nothing offers it; a wait the server names is counted from when it said so;
 * a send whose answer was lost keeps its id, so sending again can't send twice.
 *
 * The chat the draft is about adds its agent and model to the app details here, from the
 * server's own list: the window names only the chat.
 */
import type { ClientMessage, FeedbackDraft, FeedbackStatus } from '@yolren/contracts'
import { isIndeterminate } from '../core/dev'
import type { ServerDraft, ServerStatus } from '../core/dev-feedback'
import type { Connection, Emit, ProjectsStore } from '../core/types'

export type FeedbackClientMessage = Extract<ClientMessage, { type: `feedback.${string}` }>

const OFF: FeedbackStatus = { known: true, enabled: false, reason: 'not_configured' }

export function createFeedbackService(deps: {
  connection: Connection
  projects: ProjectsStore
  emit: Emit
  now?: () => number
}): { handle(message: FeedbackClientMessage): void } {
  const { connection, projects, emit } = deps
  const now = deps.now ?? Date.now
  let status: FeedbackStatus = { known: false, enabled: false }
  let watching = false
  /** The status asked for last: an older answer that comes later doesn't count. */
  let generation = 0

  const tell = () => emit({ type: 'feedback.status', status })

  const accept = (next: FeedbackStatus) => {
    const same =
      next.known === status.known &&
      next.enabled === status.enabled &&
      next.reason === status.reason &&
      next.waitUntil === status.waitUntil
    status = next
    if (!same && watching) tell()
  }

  const check = () => {
    const asked = ++generation
    connection.request('feedback.status', {}).then(
      (answer: ServerStatus) => {
        if (asked !== generation) return
        if (typeof answer?.enabled !== 'boolean') return accept(OFF)
        accept({
          known: true,
          enabled: answer.enabled,
          ...(answer.reason ? { reason: answer.reason } : {}),
          ...(answer.retryAfterMs ? { waitUntil: now() + answer.retryAfterMs } : {}),
        })
      },
      // A server from before feedback ("unknown method"), or none: nothing offers it.
      () => {
        if (asked === generation) accept(OFF)
      },
    )
  }

  /** The draft as the server takes it: the chat's agent and model from the server's list. */
  const serverDraft = (draft: FeedbackDraft): ServerDraft => {
    const session = draft.chat ? projects.session(draft.chat)?.session : undefined
    const email = draft.email?.trim()
    return {
      kind: draft.kind,
      message: draft.message,
      ...(email ? { email } : {}),
      includeError: draft.includeError && draft.error !== undefined,
      includeDiagnostics: draft.includeDiagnostics,
      context: {
        source: draft.from,
        ...(session ? { threadId: session.id, provider: session.provider } : {}),
        // An agent of a provider's own (an ACP agent, a custom harness) goes unnamed.
        ...(session?.agent ? { custom: true } : {}),
        ...(session?.model ? { model: session.model } : {}),
        ...(draft.surface ? { surface: draft.surface } : {}),
        ...(draft.error ? { error: draft.error } : {}),
      },
    }
  }

  // A new connection may be another server, or this one restarted with another build.
  connection.onState((state) => {
    if (state === 'open' && watching) check()
  })

  return {
    handle(message) {
      switch (message.type) {
        case 'feedback.watch':
          if (!watching) {
            watching = true
            check()
          }
          return tell()
        case 'feedback.check':
          return check()
        case 'feedback.preview': {
          const { id } = message
          connection.request('feedback.preview', serverDraft(message.draft)).then(
            ({ payload, redactions }) =>
              emit({ type: 'feedback.previewed', id, payload, redactions }),
            (error: unknown) =>
              emit({
                type: 'feedback.previewed',
                id,
                error: error instanceof Error ? error.message : String(error),
              }),
          )
          return
        }
        case 'feedback.send': {
          const { id } = message
          connection
            .request('feedback.submit', { ...serverDraft(message.draft), submissionId: id })
            .then(
              (result) => {
                if (result.ok) emit({ type: 'feedback.sent', id, ok: true })
                else
                  emit({
                    type: 'feedback.sent',
                    id,
                    ok: false,
                    failure: result.code,
                    message: result.message,
                    ...(result.retryAfterMs ? { waitUntil: now() + result.retryAfterMs } : {}),
                  })
              },
              (error: unknown) =>
                emit({
                  type: 'feedback.sent',
                  id,
                  ok: false,
                  failure: 'unreachable',
                  // The draft may have arrived and its answer been lost: sent again, it keeps
                  // its id, so the server sends it once.
                  ...(isIndeterminate(error) ? { lost: true } : {}),
                }),
            )
            // A send changes what may be sent next (a wait, a daily limit, a pause).
            .finally(check)
          return
        }
      }
    },
  }
}

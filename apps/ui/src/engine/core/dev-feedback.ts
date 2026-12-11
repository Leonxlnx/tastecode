/**
 * TasteCode's server protocol for feedback (`feedback.status`, `feedback.preview`,
 * `feedback.submit`), as the engine's feedback service (`engine/feedback`) uses it. With
 * `dev.ts` the only place the feedback half reaches into `@harness/contracts`, so a move of
 * the server's shapes changes this file and the service.
 */
export type {
  FeedbackDraft as ServerDraft,
  FeedbackStatus as ServerStatus,
} from '@harness/contracts'

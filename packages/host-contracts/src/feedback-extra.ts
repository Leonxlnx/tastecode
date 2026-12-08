/**
 * Feedback to the TasteCode team: a short message, a kind, an optional email, and what the
 * user chose to attach. Nothing leaves the computer until Send. TasteCode's server builds the
 * payload from the draft alone, strips paths and secrets from it, and shows that exact text
 * first (`feedback.previewed`), so what the user reads is what the team's inbox receives. A
 * build without the inbox's key can't send feedback, and says so (`FeedbackStatus.enabled`).
 * Answered by the engine from the server (`feedback.*` there); the desktop host has no part.
 */

/** What it's about, as the team's inbox sorts it. */
export type FeedbackKind = 'bug' | 'idea' | 'question' | 'praise' | 'other'

/** Where the sheet was opened from. Sent only as a short label. */
export type FeedbackFrom = 'account_menu' | 'command_palette' | 'slash_command' | 'error_report'

/** What the user means to send. */
export type FeedbackDraft = {
  kind: FeedbackKind
  /** What they wrote. May be empty only when an error is attached. */
  message: string
  /** Only what they typed, for a reply; never filled in for them. */
  email?: string
  /** Attach `error` (when there is one). */
  includeError: boolean
  /** Attach the app's version, the system, and the chat's agent and model. */
  includeDiagnostics: boolean
  from: FeedbackFrom
  /** The chat it's about: its agent and model go with the app details, and its folder is
      cut out of an attached error. Its words never go. */
  chat?: string
  /** Where the user was. */
  surface?: 'chat' | 'pull_requests' | 'settings'
  /** An error TasteCode showed, to attach (a failed turn's). */
  error?: { kind: 'turn' | 'action' | 'provider' | 'models'; message: string }
}

/** Whether this build can send feedback now. */
export type FeedbackStatus = {
  /** False until the server has said. */
  known: boolean
  /** This build can send feedback. False: every way in stays hidden. */
  enabled: boolean
  /** Why it can't: no inbox in this build, the team paused it, or the inbox can't be reached. */
  reason?: 'not_configured' | 'paused' | 'unavailable'
  /** No sending before this moment (Unix ms): a wait after the last one, or a limit. */
  waitUntil?: number
}

/** Why a send didn't happen, in the server's codes. */
export type FeedbackFailure =
  | 'not_configured'
  | 'empty'
  | 'cooldown'
  | 'daily_limit'
  | 'duplicate'
  | 'busy'
  | 'rejected'
  | 'rate_limited'
  | 'paused'
  | 'unavailable'
  | 'network'
  | 'timeout'
  /** TasteCode's own server didn't answer. */
  | 'unreachable'

/** Window → engine. */
export type FeedbackClientMessage =
  /** Start hearing whether feedback can be sent (`feedback.status`), at once and on change. */
  | { type: 'feedback.watch' }
  /** Ask the server again whether feedback can be sent (the sheet opening). */
  | { type: 'feedback.check' }
  /** The exact text a draft would send, with paths and secrets taken out: answered with
      `feedback.previewed` under the same `id`. */
  | { type: 'feedback.preview'; id: string; draft: FeedbackDraft }
  /** Send a draft. `id` is a new UUID per draft; sending the same draft again (a lost answer)
      keeps it, and the server sends it once. Answered with `feedback.sent`. */
  | { type: 'feedback.send'; id: string; draft: FeedbackDraft }

/** Engine → window. */
export type FeedbackHostMessage =
  | { type: 'feedback.status'; status: FeedbackStatus }
  /** A preview, or why there's none (the server's words). `redactions`: how many paths and
      secrets were taken out. */
  | {
      type: 'feedback.previewed'
      id: string
      payload?: string
      redactions?: number
      error?: string
    }
  /** How a send went. Failed: why, in words to show, and when it can be tried again.
      `lost`: the answer went missing on the way, so the draft may have arrived: sending it
      again keeps its id. Otherwise the next send of it is a new one. */
  | {
      type: 'feedback.sent'
      id: string
      ok: boolean
      failure?: FeedbackFailure
      message?: string
      waitUntil?: number
      lost?: boolean
    }

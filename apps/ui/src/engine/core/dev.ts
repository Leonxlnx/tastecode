/**
 * TasteCode's server protocol and the client helpers in `../lib` (from the classic client), as
 * the engine uses them. With `dev-runtime.ts` this is the only place of the chat half that
 * reaches into `@harness/contracts` and `../lib`, so a move of either changes two files.
 *
 * Nothing here touches the page (`window`): the chat mapping and its tests load it in Node.
 * What does (the WebSocket transport, the desktop bridge) is in `dev-runtime.ts`.
 */
export type {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRequest,
  ApprovalReview,
  BrowserCommand,
  BrowserResult,
  Capabilities,
  ChannelName,
  DataOf,
  DomainEvent,
  Item,
  MethodName,
  Model,
  ParamsOf,
  PlanStep,
  ProviderCommand,
  ProviderId,
  ProviderStatus,
  QueuedTurn,
  ResultOf,
  SessionSearchResult,
  Subagent,
  ThreadInboxStatus,
  ThreadLifecycle,
  ThreadSettings,
  Usage,
  UserInputQuestion,
  UserInputRequest,
} from '@harness/contracts'
export type { ConnectionState, MissingServer, Transport } from '../lib/transport.js'
// The address bar's rule (https anywhere, plain http on this machine only), which the desktop
// shell enforces too (apps/desktop/src/embedded-browser.ts).
export { browserAddress } from '../lib/browser-url.js'
export { parseToolCall, toolArgumentSnippet } from '../lib/tool-call-text.js'

/** The server may have taken a request whose answer was lost (the transport's
    `IndeterminateRequestError`, told by its name so this file stays free of the page). */
export const isIndeterminate = (error: unknown): boolean =>
  error instanceof Error && error.name === 'IndeterminateRequestError'

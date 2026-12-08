/**
 * TasteCode's server protocol and the classic client's helpers, as the engine uses them.
 * With `dev-runtime.ts` this is the only place in `apps/ui` that reaches into
 * `@harness/contracts` and `apps/web/src`, so a move of either changes two files.
 *
 * Nothing here touches the page (`window`): the chat mapping and its tests load it in Node.
 * What does (the WebSocket transport, the desktop bridge) is in `dev-runtime.ts`.
 */
export type {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRequest,
  ApprovalReview,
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
export type { ConnectionState, MissingServer, Transport } from '../../../../web/src/transport.js'
export { parseToolCall, toolArgumentSnippet } from '../../../../web/src/ui/tool-call-text.js'

/** The server may have taken a request whose answer was lost (the transport's
    `IndeterminateRequestError`, told by its name so this file stays free of the page). */
export const isIndeterminate = (error: unknown): boolean =>
  error instanceof Error && error.name === 'IndeterminateRequestError'

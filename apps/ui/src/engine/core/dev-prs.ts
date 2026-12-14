/**
 * TasteCode's server protocol for acting on a pull request, as the engine's `pr.*` half uses
 * it (`engine/prs/service.ts`). The server's own types, by name, so a move of
 * `@harness/contracts` changes this file and `dev.ts` only.
 */
export type {
  PullRequestAction,
  PullRequestDetail,
  PullRequestMetadataOptions,
} from '@harness/contracts'

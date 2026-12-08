/**
 * TasteCode's server protocol for committing, pushing and opening a pull request, as the
 * engine's `repo.*` half uses it (`engine/git/write.ts`). The server's own types, by name,
 * so a move of `@harness/contracts` changes this file and `dev.ts` only.
 */
export type {
  CheckoutPullRequest,
  CheckoutPullRequestResult,
  PullRequestCreateResult,
} from '@harness/contracts'

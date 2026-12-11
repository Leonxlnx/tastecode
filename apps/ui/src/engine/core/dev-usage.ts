/**
 * TasteCode's server protocol for the usage history (`usage.history`, `usage.resetHistory`
 * and the `usage.changed` push) and its account names (`accounts.list`), as the engine's usage
 * service (`engine/usage`) uses it. With `dev.ts` the only place the usage half reaches into
 * `@harness/contracts`, so a move of the server's shapes changes this file and the service.
 */
export { DEFAULT_ACCOUNT_ID } from '@harness/contracts/ids'
export type { UsageHistoryRange, UsageHistoryResult, UsageHistoryTotals } from '@harness/contracts'

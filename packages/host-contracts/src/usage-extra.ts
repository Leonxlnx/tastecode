/**
 * Usage history (Settings › Usage): what the agents used on this computer, read from their
 * own local histories by TasteCode's server and priced at public API list prices. Per period,
 * per agent, per model and per day (a week to a slot on long periods). The window shows it
 * and can ask for new usage now, or for the index to be built again from scratch. Answered by
 * the engine from the server (`usage.history`, `usage.resetHistory` there); the desktop host
 * has no part.
 */

/** A period the page can show: the last 7, 30 or 90 days, the last year, or everything. */
export type UsagePeriod = '7d' | '30d' | '90d' | '365d' | 'all'

/** Tokens, and what they'd cost at public API list prices (US dollars). */
export type UsageFigures = { tokens: number; value: number }

/** One step of the period's time axis: a day, or a week on a long period. */
export type UsageSlot = UsageFigures & {
  /** Its first and last day, `YYYY-MM-DD` (the same day for a day). */
  start: string
  end: string
}

/** A model an agent used in the period. */
export type UsageModel = UsageFigures & {
  /** The model's own id, as the agent named it ("claude-opus-4-5"). */
  name: string
  sessions: number
  /** Its value is at its own public price, a sibling model's (so approximate), or unknown. */
  pricing: 'exact' | 'family' | 'unpriced'
}

/** One sign-in of an agent, when its usage is split over more than one. */
export type UsageAccount = UsageFigures & { id: string; label: string; sessions: number }

/** One agent's usage in the period. */
export type UsageAgent = UsageFigures & {
  /** The server's provider id (`claude-code`, `codex`, …). */
  id: string
  name: string
  sessions: number
  /** Days of the period it was used on. */
  activeDays: number
  /** One entry per slot of the period (`UsageHistory.slots`), in their order. */
  slots: UsageFigures[]
  /** By value, then tokens. */
  models: UsageModel[]
  /** Only when its usage is split over more than one sign-in: the default one first. */
  accounts?: UsageAccount[]
}

/** The period's usage. */
export type UsageHistory = UsageFigures & {
  period: UsagePeriod
  /** The period's first and last day, `YYYY-MM-DD`. */
  startDate: string
  endDate: string
  /** Days in the period, and those with any use. */
  days: number
  activeDays: number
  sessions: number
  /** Days to a slot of the time axis: 1, or 7 on a period longer than a quarter. */
  span: 1 | 7
  slots: UsageSlot[]
  /** Agents with use in the period, by value then tokens. */
  agents: UsageAgent[]
  /** What prompt caching saved, at the same prices. */
  cacheSavings: number
  /** Share of the tokens with a known price (0 to 1); absent without tokens. */
  priced?: number
  /** The agents whose local history could be read, by name. */
  sources: string[]
  /** When the index was last built (Unix ms; 0: not yet), and from how many files. */
  indexedAt: number
  files: number
  /** The server is reading the histories now: how far it is. The figures grow as it goes. */
  scanning?: { done: number; total: number }
  /** What the server says about the figures (a model it couldn't price, a scan that failed). */
  warnings: string[]
}

/** What's asked of the usage history, for what's under way and what didn't happen. */
export type UsageAction = 'read' | 'rebuild'

/** The usage history as it stands, told whole on every change (`usage.state`). */
export type UsageState = {
  /** The period being shown. */
  period: UsagePeriod
  /** The period's figures. Kept while a newer read runs, or after one fails. Absent until
      the first answer (or with none to give). */
  history?: UsageHistory
  /** A read is under way. */
  reading: boolean
  /** The index is being cleared, before it's read again. */
  rebuilding?: boolean
  /** The index was cleared and is being read again from the start (until it's read). */
  rebuilt?: boolean
  /** The last thing asked that didn't happen, and why (the server's words). Cleared by the
      next one of the same kind. */
  failed?: { action: UsageAction; error: string }
}

/** Window → engine. */
export type UsageClientMessage =
  /** Show a period: answered with `usage.state` at once and on every change, and read again
      while the server is still indexing, until `usage.unwatch`. */
  | { type: 'usage.watch'; period: UsagePeriod }
  /** The page is gone: stop reading on its own. */
  | { type: 'usage.unwatch' }
  /** Look for new usage now (the server reads the histories again). */
  | { type: 'usage.refresh' }
  /** Clear the generated index and read every agent's history again from the start. The
      agents' own histories and TasteCode's chats aren't touched. */
  | { type: 'usage.rebuild' }

/** Engine → window. */
export type UsageHostMessage = { type: 'usage.state'; usage: UsageState }

import type { ApprovalMode, DomainEvent, Item } from './domain.js'

/** Local provider history. These server-only records never carry credentials. */
export type ProviderHistorySession = {
  id: string
  workspacePath: string
  title: string
  /** `title` is a name the provider or its user gave the session, not its first prompt. */
  named?: boolean
  createdAt: number
  updatedAt: number
  /** Changes whenever the saved transcript changes. */
  revision: string
  /** Provider-owned helper conversation; never import as a user-facing chat. */
  internal?: boolean
  archived?: boolean
  /** Provider-owned locator, interpreted only by its history adapter. */
  locator?: string
  /** The access level the session last ran with, when its transcript records one. */
  approval?: ApprovalMode
}

/**
 * Metadata the server keeps between refreshes and restarts, so a source can
 * skip re-reading transcripts that did not change. `locator` is a source-owned
 * key for one saved transcript, such as its file path; `revision` is the
 * source's own cheap fingerprint of it, such as size and modification time.
 * Both are opaque to the server.
 */
export type ProviderHistoryListOptions = {
  /**
   * The session the source reported for this locator at exactly this
   * revision, `null` when the source reported that it lists no session, or
   * `undefined` when nothing is known and the source must read it.
   */
  cached?(locator: string, revision: string): ProviderHistorySession | null | undefined
  /**
   * Record what the source computed for this locator and revision; `null`
   * means the transcript lists no session. After a list() call the server may
   * forget locators that neither callback named during it.
   */
  remember?(locator: string, revision: string, session: ProviderHistorySession | null): void
}

/** A saved session with a turn running right now in another app. */
export type ProviderLiveSession = {
  /** The session's id, as `list()` reports it. */
  id: string
  /**
   * Changes whenever the session's saved transcript changes, so the server reads it
   * again while the turn runs. Opaque to the server.
   */
  fingerprint: string
}

/**
 * What one read of a saved session took from it. Turns are named by the ids `events` give
 * them. What it says nothing about is as the reads before it left it.
 */
export type ProviderHistoryRead = {
  /** Whole turns as the session has them now, and the new work of those in `cut`. */
  events: DomainEvent[]
  /** The session has more before these turns, which earlier reads gave (`since`). */
  later?: true
  /** Turns among them that miss earlier items: what earlier reads gave of those stays. */
  cut?: string[]
  /** Those of `cut` that an earlier read gave already, so they are no new turns. */
  known?: string[]
  /** Turns an earlier read can have given that the session no longer has under that name. */
  gone?: string[]
  /** The same for single items of the turns in `cut`. */
  goneItems?: string[]
  /**
   * The session goes on after these turns, with one that began at this time: one read holds
   * only so much. Read on from `mark` for the rest.
   */
  until?: number
  /** Passed as `since`, the next read goes on from here. Opaque to the server. */
  mark?: string
}

export type ProviderHistorySource = {
  /**
   * The provider saves no times for its messages: those of `read()` only give their order.
   * The server then finds the turns it ran itself by their order and words, and dates the
   * others itself.
   */
  timesEstimated?: true
  /** Sources that ignore `options` keep working; they only re-read more. */
  list(options?: ProviderHistoryListOptions): Promise<ProviderHistorySession[]>
  /** Resolve older adapter thread IDs to the native saved-session identity. */
  resolveSessionId?(threadId: string): string
  /**
   * Use session.id as the thread id; the server maps it to its stable local id.
   * `localTurnIds` names native turns already in the local log. The server drops
   * their echoes, so a source may leave out their items instead of parsing them.
   */
  read(
    session: ProviderHistorySession,
    options?: { localTurnIds?: ReadonlySet<string> },
  ): Promise<DomainEvent[]>
  /**
   * The same for a session of any length: saved sessions reach many gigabytes, and one held
   * whole ends the server. It reads on from `since`, the mark of a read whose events were all
   * kept. Without one, or where that no longer tells, it begins at the session's beginning.
   * It rejects soon after `signal` is aborted.
   */
  readOn?(
    session: ProviderHistorySession,
    options?: { localTurnIds?: ReadonlySet<string>; since?: string; signal?: AbortSignal },
  ): Promise<ProviderHistoryRead>
  /**
   * Read a native sub-agent's conversation without launching a provider. The server
   * supplies its stored parent item, never a client-provided path or transcript id.
   * Missing transcripts return an empty list; sources without this capability omit it.
   * It is asked again every few seconds while the sub-agent runs, so a source answers an
   * unchanged file from memory and replaces inline image data with a short placeholder.
   * One that is longer than a read may hold comes with its newest items only, and `leftOut`
   * is told how many older ones there are.
   */
  readSubagentTranscript?(
    session: ProviderHistorySession,
    item: Item,
    leftOut?: (items: number) => void,
  ): Promise<Item[]>
  /**
   * Sessions with a turn running right now outside TasteCode: in the provider's CLI
   * in a terminal, or in its own app. Asked every few seconds while the app is in
   * use, so a source reads only small files to answer. A source that cannot tell
   * whether a session is running omits it, and its sessions show as they were saved.
   */
  live?(): Promise<ProviderLiveSession[]>
  dispose?(): void | Promise<void>
}

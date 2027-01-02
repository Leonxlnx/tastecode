import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { DEFAULT_ACCOUNT_ID, PRODUCT_NAME } from '@harness/contracts'
import type {
  DomainEvent,
  Item,
  ProviderHistoryListOptions,
  ProviderHistoryRead,
  ProviderHistorySession,
  ProviderHistorySource,
  ProviderId,
} from '@harness/contracts'
import { checkoutOwner } from './checkout-owner.js'
import { isBackgroundWorkspace } from './background-workspace.js'
import { settleTimes, type SavedMoment } from './estimated-times.js'
import { withoutCreatifyNote } from './creatify.js'
import { nameWithoutContextNote, withoutContextNote } from './context-note.js'
import { nameWithoutMemoryNote, withoutMemoryNote } from './memory-note.js'
import { withoutPickedNote } from './picked.js'
import { withKeptPictures } from './imported-pictures.js'
import {
  noLocalHistory,
  Store,
  type LocalHistory,
  type ProviderHistoryEntry,
  type ProviderHistoryListing,
  type ProviderHistoryPart,
  type ProviderHistoryProgress,
  type StoredThread,
} from './store.js'
import { projectHistoryItems, withoutContinuationContext } from './side-chat.js'
import { inEveryProductName, startingText } from './earlier-product-names.js'
import { PLAN_ONLY_INSTRUCTION } from './plan-mode.js'
import {
  DESIGN_FOLLOW_UP_NOTICES,
  DESIGN_FOLLOW_UP_STARTS,
  DESIGN_PHASE_MARKER,
  RESTORE_CONTEXT_NOTICES,
  SUBAGENTS_FINISHED_LINE,
  WENT_ON_LINE,
  isGoOnPrompt,
  withoutLostTasksNotice,
} from './provider-session.js'
import { isSubagentWakePrompt, withoutUnreadSubagentResults } from './subagent-broker.js'

type Source = {
  provider: ProviderId
  history: ProviderHistorySource
  forAccount?(accountHome: string): Promise<ProviderHistorySource>
  /**
   * False for a provider TasteCode cannot reopen a saved session of: a chat
   * imported from it continues in a new session that is handed the conversation.
   */
  resumes?: boolean
}
/** `packages/contracts` has none of these: older builds and other sources go without them. */
type SavedSession = ProviderHistorySession & {
  /** Its source says that a program ran it and no person asked for it: no chat by itself. */
  startedByProgram?: true
  /** Only that keeps it out, and nobody chose so (`#missedByImport`). */
  missedByImport?: true
  /** A person brought its chat in, so it stays. */
  chosen?: true
}
type Imported = {
  provider: ProviderId
  threadId: string
  session: SavedSession
  loadedRevision: string | null
}

/** A saved session that is read in more than one part, between two of them. */
type Reading = {
  mark: string
  prompts: MatchedPrompts
  /**
   * It began at the session's beginning in a chat that has rows of it already: those that no
   * part held are gone at its end. `said`: the prompts, by which an earlier session's are told.
   */
  whole?: {
    kept: Set<string>
    cut: Set<string>
    said: ProviderHistoryEntry[]
  }
  /** What the merge of one part leaves for the next one. */
  rows: NonNullable<ProviderHistoryPart['rows']>
}
/** Before the revision a chat notes when only the first parts of its session were read. */
const PART_READ = 'part:'
/** How many chats' own turns are kept for their next read. */
const LOCAL_HISTORIES = 8
/** How many of the newest turns and prompts of ours a chat remembers between two reads. */
const REMEMBERED_PROMPTS = 256
/** How long a turn that is about to start waits for its chat's reading, before that is called off. */
const TURN_WAIT_MS = 2_000
/** And then for the reading to end, which a source may not do before it is through. */
const CALLED_OFF_WAIT_MS = 500
/** An agent writes a session a little later than the last message another app shows of it. */
const COPIED_SLACK_MS = 60 * 60_000

/** The row of a workflow as that of one of its agents. */
function ofWorkflow(item: Item, agentId: string): Item {
  const agent = item.subagent?.workflow?.agents?.find((one) => one.transcriptId === agentId)
  if (!agent) throw new Error('Agent not found in this workflow')
  const state = agent.state === 'queued' ? 'running' : agent.state
  return { ...item, subagent: { id: agentId, transcriptId: agentId, state } }
}

/** Metadata is refreshed in the background; transcripts are read only when opened. */
export class ProviderHistory {
  #entries = new Map<string, Imported>()
  #byThread = new Map<string, Imported>()
  #refreshing: Promise<boolean> | undefined
  #reading = new Map<string, Promise<boolean>>()
  /** Chats somebody opened since the start, also those that could not be read. */
  #opened = new Set<string>()
  /**
   * Readings from a session's beginning, between two parts, by their chats. A turn that starts
   * in the chat ends one; the next goes on from there, or a busy chat never got to its end.
   */
  #begun = new Map<string, { reading: Reading; session: string; loadedRevision: string }>()
  /** Ends the reading of each chat that has one. */
  #callsOff = new Map<string, AbortController>()
  /** Chats whose long reading a turn ended, for the poll to go on with, and those it has since. */
  #unfinished = new Set<string>()
  #wentOn = new Set<string>()
  /** How many undone restores of a chat its reads know of. */
  #undone = new Map<string, number>()
  /** The turns that ran here in the chats read last, as far as they were looked for. */
  #local = new Map<string, LocalHistory>()
  /** Internal sessions are never imported, so one absent copy stays absent. */
  #internalWithoutCopy = new Set<string>()
  /** Settles once each provider's first scan is done, whether it found anything or failed. */
  #scanned = new Map<ProviderId, { done: Promise<void>; settle: () => void }>()
  /** Each source's stored listings, read from the store at its first scan. */
  #listings = new Map<ProviderId, Map<string, ProviderHistoryListing>>()
  #closed = false
  #accountSources = new Map<string, Promise<ProviderHistorySource>>()
  /** What each source listed at its last scan, project or not, for the import list. */
  #listed = new Map<ProviderId, SavedSession[]>()
  /** Sources whose latest scan failed, so nobody waits on a listing that is not coming. */
  #listFailed = new Set<ProviderId>()
  /**
   * Chats with a turn running outside TasteCode (in the provider's CLI or app), with
   * the fingerprint of the transcript last read for each, from the last `pollLive`.
   */
  #elsewhere = new Map<string, string>()
  /** The turn still running in each such chat, as its local history names it. */
  #openTurns = new Map<string, string>()
  /**
   * Chats TasteCode itself ran a turn in, with when it last did and the fingerprint
   * their session had at the first poll once that turn settled. A provider that saves no
   * end for a stopped or lost turn (Cursor never saves one; a CLI killed mid-turn) leaves
   * the session looking like a turn under way. It runs elsewhere once that fingerprint
   * changes.
   */
  #ownTurns = new Map<string, { at: number; fingerprint?: string }>()
  /** Live sessions no listing had, each of which asked for one refresh. */
  #unlistedLive = new Set<string>()
  /**
   * A fingerprint change or the end of a run can require a read at the same listed revision.
   * `grown`: asked for by a run that goes on, whose clients are told to read it.
   */
  #liveReads = new Map<string, { retry: boolean; grown?: true }>()
  /** Chats running elsewhere with more to read than their clients know of; see `#toldToRead`. */
  #untold = new Set<string>()
  /** When each chat that runs elsewhere was last read, and how long that took. */
  #lastReads = new Map<string, { ended: number; took: number }>()
  #polling: Promise<string[]> | undefined

  constructor(
    private store: Store,
    private sources: Source[],
    private hooks: {
      isBusy(threadId: string): boolean
      /** Whether a prompt is on its way to this chat, whose turn does not run yet. */
      awaitsTurn?(threadId: string): boolean
      /** Whether TasteCode's own agent still works in this chat after its turn ended. */
      worksInBackground?(threadId: string): boolean
      canImport?(): boolean
      changed(threadIds: string[]): void
      /**
       * Chats running elsewhere whose sessions saved more. Nothing is read for them until
       * a client opens one (a history read loads it) or the run ends.
       */
      grew?(threadIds: string[]): void
      log(message: string): void
      accountHome?(threadId: string): string | undefined
      /** Where the pictures of saved prompts are kept. Absent: they stay in the chat's rows. */
      attachmentsDir?: string
    },
  ) {
    for (const entry of store.providerHistories()) this.#remember(entry)
    for (const { provider, history } of sources) {
      if (history.timesEstimated) store.noteEstimatedTimes(provider)
      let settle!: () => void
      const done = new Promise<void>((resolve) => (settle = resolve))
      this.#scanned.set(provider, { done, settle })
    }
  }

  /**
   * Resolves once this provider's saved sessions were scanned for the first
   * time. A chat of one provider needs only its own scan before it is read or
   * continued; a large Claude history took 30-180 s, and a Codex turn waited
   * for all of it. `threadId`: the chat somebody opened, which that scan must not take away.
   */
  scanned(provider: ProviderId, threadId?: string): Promise<void> {
    if (this.#closed) return Promise.resolve()
    if (threadId !== undefined) this.#opened.add(threadId)
    return this.#scanned.get(provider)?.done ?? Promise.resolve()
  }

  /** Whether a saved provider session is linked to this chat, so a load may merge outside turns. */
  hasCopy(threadId: string): boolean {
    const entry = this.#byThread.get(threadId)
    return entry !== undefined && !entry.session.internal
  }

  /** A source that has no listing to offer because its scan failed. */
  listFailed(provider: ProviderId): boolean {
    return this.#listFailed.has(provider) && !this.#listed.has(provider)
  }

  /** Whether a turn of this chat runs outside TasteCode right now. */
  runningElsewhere(threadId: string): boolean {
    return this.#elsewhere.has(threadId) && !this.hooks.isBusy(threadId)
  }

  /** Whether all that the last listing found in the chat's session was read, and none runs now. */
  isReadInFull(threadId: string): boolean {
    const entry = this.#byThread.get(threadId)
    return entry !== undefined && !this.#needsRead(entry) && !this.#elsewhere.has(threadId)
  }

  /**
   * The turn of a chat that runs outside TasteCode. Its saved transcript has no end
   * for it yet, so the reader ended it as interrupted; clients leave that end out.
   */
  openTurn(threadId: string): string | undefined {
    return this.runningElsewhere(threadId) ? this.#openTurns.get(threadId) : undefined
  }

  /**
   * TasteCode ran a turn in these chats that has ended: finished, stopped, lost with
   * its agent, or cut off by a restart. Until their saved sessions change again, a
   * turn they show as under way is that one, not a turn running in another app.
   */
  ranHere(threadIds: Iterable<string>): void {
    const at = performance.now()
    for (const threadId of threadIds) {
      const provider = this.store.thread(threadId)?.provider
      // Only a provider that reports running sessions can show that turn as under way.
      if (this.sources.some((source) => source.provider === provider && source.history.live))
        this.#ownTurns.set(threadId, { at })
    }
  }

  /** Whether a session reported as running is still as TasteCode's own last turn left it. */
  #ownLeftover(threadId: string, fingerprint: string, asked: number): boolean {
    const own = this.#ownTurns.get(threadId)
    if (!own) return false
    // Asked before that turn ended, or so soon after that its stopped process may still be
    // writing: Cursor reports a stopped turn's end before its process tree is gone.
    if (asked - own.at < OWN_TURN_SETTLE_MS) return true
    if (own.fingerprint === undefined) {
      own.fingerprint = fingerprint
      return true
    }
    if (own.fingerprint === fingerprint) return true
    // Written since, by something other than TasteCode.
    this.#ownTurns.delete(threadId)
    return false
  }

  /**
   * Asks each source which of its sessions run outside TasteCode now, and reads
   * the transcripts of those that started or ended since the last poll. One that
   * grew is read when it is next loaded, as opening it does.
   * Resolves the chats whose running state or history changed.
   */
  pollLive(): Promise<string[]> {
    if (this.#closed) return Promise.resolve([])
    return (this.#polling ??= this.#pollLive().finally(() => {
      this.#polling = undefined
    }))
  }

  async #pollLive(): Promise<string[]> {
    const next = new Map<string, string>()
    let unlisted = false
    const started = performance.now()
    const reported = new Set<string>()
    const unanswered = new Set<ProviderId>()
    await Promise.all(
      this.sources.map(async ({ provider, history }) => {
        if (!history.live) return
        const asked = performance.now()
        const sessions = await history.live().catch(() => {
          unanswered.add(provider)
          return []
        })
        for (const { id, fingerprint } of sessions) {
          const key = `${provider}:${history.resolveSessionId?.(id) ?? id}`
          const entry = this.#entries.get(key)
          if (!entry) {
            // Started since the last listing: list again once to import it.
            if (!this.#unlistedLive.has(key)) unlisted = true
            this.#unlistedLive.add(key)
            continue
          }
          if (entry.session.internal || !this.store.thread(entry.threadId)) continue
          reported.add(entry.threadId)
          // TasteCode runs this turn itself; it is no outside run.
          if (
            this.hooks.isBusy(entry.threadId) ||
            this.hooks.worksInBackground?.(entry.threadId) === true
          ) {
            this.#ownTurns.set(entry.threadId, { at: performance.now() })
            continue
          }
          if (this.#ownLeftover(entry.threadId, fingerprint, asked)) continue
          next.set(entry.threadId, fingerprint)
        }
      }),
    )
    if (this.#closed) return []
    for (const [threadId, own] of this.#ownTurns) {
      // Not saved yet: a stopped process may still write the turn within its settle time.
      if (reported.has(threadId) || started - own.at < OWN_TURN_SETTLE_MS) continue
      // No session showed that turn for longer than any provider counts one as running.
      if (own.fingerprint === undefined && started - own.at > OWN_TURN_UNSEEN_MS) {
        this.#ownTurns.delete(threadId)
        continue
      }
      const entry = this.#byThread.get(threadId)
      if (entry && unanswered.has(entry.provider)) continue
      // Its session no longer shows a turn under way, so the next one starts elsewhere.
      // A chat no listing linked yet is kept: its session could not be matched to it.
      if (entry || !this.store.thread(threadId)) this.#ownTurns.delete(threadId)
    }
    const changed = new Set<string>()
    const reread = new Set<string>()
    for (const [threadId, fingerprint] of next) {
      const before = this.#elsewhere.get(threadId)
      if (before === fingerprint) continue
      if (before === undefined) {
        changed.add(threadId)
        reread.add(threadId)
        continue
      }
      // Still running: a whole read every few seconds is wasted on a chat nobody has open.
      this.#liveReads.set(threadId, {
        retry: this.#liveReads.get(threadId)?.retry ?? false,
        grown: true,
      })
      this.#untold.add(threadId)
    }
    for (const threadId of this.#elsewhere.keys()) {
      if (next.has(threadId)) continue
      // The turn ended: read its end, which the transcript now has.
      changed.add(threadId)
      reread.add(threadId)
      this.#openTurns.delete(threadId)
      this.#lastReads.delete(threadId)
    }
    this.#elsewhere = next
    for (const threadId of reread) this.#liveReads.set(threadId, { retry: false })
    for (const [threadId, request] of this.#liveReads) {
      if (!reread.has(threadId) && !request.retry) continue
      if (!this.#byThread.has(threadId) || !this.store.thread(threadId)) {
        this.#liveReads.delete(threadId)
        continue
      }
      try {
        if (await this.load(threadId)) changed.add(threadId)
      } catch {
        // The next poll or read tries again.
      }
    }
    this.#goOn()
    for (const threadId of this.#wentOn) changed.add(threadId)
    this.#wentOn.clear()
    if (unlisted) void this.refresh()
    const grown = this.#toldToRead(changed)
    if (grown.length && !this.#closed) this.hooks.grew?.(grown)
    return [...changed]
  }

  /** Goes on with long readings that a turn ended. The other chats do not wait for them. */
  #goOn(): void {
    for (const threadId of this.#unfinished) {
      if (this.hooks.isBusy(threadId) || this.hooks.awaitsTurn?.(threadId)) continue
      this.#unfinished.delete(threadId)
      this.#tellLater(threadId, this.load(threadId))
    }
  }

  /** Has the next poll tell the clients what a reading that nobody waits for changed. */
  #tellLater(threadId: string, reading: Promise<boolean>): void {
    void reading.then(
      (changed) => {
        if (changed) this.#wentOn.add(threadId)
      },
      // The chat's next read or turn tries again.
      () => undefined,
    )
  }

  /**
   * The chats running elsewhere whose clients are told now that there is more to read.
   * Every read goes through the whole saved session, which takes seconds for a long one. Told
   * at every poll, the clients that show it would have the server read all the time.
   */
  #toldToRead(changed: ReadonlySet<string>): string[] {
    return [...this.#untold].filter((threadId) => {
      const entry = this.#byThread.get(threadId)
      // Announced as changed, over, or read since by a client that opened it.
      if (
        changed.has(threadId) ||
        !this.#elsewhere.has(threadId) ||
        !entry ||
        !this.#needsRead(entry)
      ) {
        this.#untold.delete(threadId)
        return false
      }
      // A read under way can predate this write, and a client would only join it.
      if (this.#reading.has(threadId) || this.#resting(threadId)) return false
      this.#untold.delete(threadId)
      return true
    })
  }

  /** Whether a chat that runs elsewhere was read so lately that showing it reads nothing. */
  #resting(threadId: string): boolean {
    const last = this.#lastReads.get(threadId)
    return (
      last !== undefined &&
      this.#elsewhere.has(threadId) &&
      performance.now() < last.ended + Math.min(last.took * READ_REST, READ_REST_MAX_MS)
    )
  }

  /** The providers that have a saved-session source. */
  providers(): ProviderId[] {
    return this.sources.map(({ provider }) => provider)
  }

  /**
   * What a provider saved that a user could import: every session of its last
   * scan, wherever it ran, except helper conversations and sessions a chat
   * left, which a deleted chat counts as. Undefined until that scan is done.
   */
  savedSessions(
    provider: ProviderId,
  ): Array<{ session: ProviderHistorySession; imported: boolean; threadId?: string }> | undefined {
    const listed = this.#listed.get(provider)
    if (!listed) return undefined
    const source = this.sources.find((candidate) => candidate.provider === provider)
    const resolve = (id: string) => source?.history.resolveSessionId?.(id) ?? id
    const native = this.#sessionThreads(provider, resolve)
    const left = new Set(this.store.leftProviderSessions(provider).map(resolve))
    return listed.flatMap((session) => {
      if (session.internal || !session.id || left.has(session.id)) return []
      if (!path.isAbsolute(session.workspacePath) || !Number.isFinite(session.createdAt)) return []
      const entry = this.#entries.get(`${provider}:${session.id}`)
      if (entry?.session.internal) return []
      const owner = native.get(session.id)
      const threadId =
        owner && owner.id !== `external:${provider}:${session.id}`
          ? owner.id
          : entry && this.store.thread(entry.threadId)?.id
      return [{ session, imported: !!threadId, ...(threadId ? { threadId } : {}) }]
    })
  }

  /**
   * Makes a saved session a chat now, without waiting for a scan. The app's
   * title, dates and archive state belong to the chat. The original provider
   * metadata stays separate for future refreshes. `created`
   * is false when the session was a chat already, so a caller undoing a failed
   * import knows the chat is not its own to remove.
   */
  adopt(
    provider: ProviderId,
    session: ProviderHistorySession,
    projectPath: string,
    saved?: Pick<ProviderHistorySession, 'title' | 'archived' | 'createdAt' | 'updatedAt'>,
  ) {
    const threadId = `external:${provider}:${session.id}`
    const created = !this.store.thread(threadId)
    // A chat this service already links keeps what it read; adopting it again would mark its
    // transcript unread, and opening it would then depend on the source being readable.
    if (!created && this.#byThread.has(threadId)) {
      this.choose(threadId)
      return { threadId, created }
    }
    if (created) {
      this.store.addProviderThread(
        threadId,
        provider,
        saved
          ? {
              ...session,
              title: saved.title || session.title,
              createdAt: saved.createdAt,
              updatedAt: saved.updatedAt,
              archived: !!(session.archived || saved.archived),
            }
          : session,
        projectPath,
      )
      this.#internalWithoutCopy.delete(threadId)
      if (this.sources.find((source) => source.provider === provider)?.resumes === false)
        this.store.rearmThreadHandover(threadId)
    }
    if (session.approval && this.store.threadApproval(threadId) === undefined)
      this.store.setThreadApproval(threadId, session.approval)
    const chosen: SavedSession = { ...session, chosen: true }
    this.store.saveProviderHistory(provider, threadId, chosen)
    this.#remember({ provider, threadId, session: chosen, loadedRevision: null })
    return { threadId, created }
  }

  /** A person brought this chat in, also when a scan had shown it before. */
  choose(threadId: string): void {
    const entry = this.#byThread.get(threadId)
    if (!entry || entry.session.chosen) return
    entry.session = { ...entry.session, chosen: true }
    this.store.noteProviderSession(threadId, entry.session)
  }

  /**
   * Whether a chat is as the listing of its session made it: no person did anything with it here,
   * as far as the server can know. In doubt one did. A chat that was opened counts as used: an
   * older build noted of the chats an import brought in only that it had read them, and unsent
   * text can be in a window that the server knows nothing of.
   */
  #untouched({ provider, threadId, session, loadedRevision }: Imported): boolean {
    if (session.chosen || loadedRevision !== null || this.#opened.has(threadId)) return false
    const thread = this.store.thread(threadId)
    if (!thread || threadId !== `external:${provider}:${session.id}`) return false
    const { lifecycle } = thread
    return (
      // Set aside for its age alone, or not at all.
      (lifecycle.state === 'active'
        ? !lifecycle.keepActive && lifecycle.wokeAt === undefined
        : lifecycle.state === 'settled' && lifecycle.reason === 'inactivity') &&
      (thread.closedAt === undefined || session.archived === true) &&
      thread.provider === provider &&
      (thread.providerSessionId ?? session.id) === session.id &&
      thread.accountId === undefined &&
      thread.title === session.title &&
      thread.lastActiveAt <= session.updatedAt &&
      !thread.pinned &&
      !thread.unread &&
      !thread.ephemeral &&
      !thread.worktreePath &&
      !thread.worktreeBranch &&
      this.store.lastSeq(threadId) === 0 &&
      Object.entries(this.store.threadSettings(threadId)).every(
        ([key, value]) => key === 'approval' && value === session.approval,
      )
    )
  }

  /** Whether the app is about to do something in a chat, or does. */
  #atWork(threadId: string): boolean {
    return (
      this.hooks.isBusy(threadId) ||
      !!this.hooks.awaitsTurn?.(threadId) ||
      !!this.hooks.worksInBackground?.(threadId) ||
      this.store.queuedThreadIds().has(threadId)
    )
  }

  /**
   * Keeps a saved session out of its folder's chats, the way a scan keeps out
   * a removed copy. A scan imports everything saved in a project's folder, so
   * without this a folder that became a project for one chosen chat would
   * bring in all the others. Importing it later still works.
   */
  holdBack(provider: ProviderId, session: Imported['session']): void {
    const known = this.#entries.get(`${provider}:${session.id}`)
    if (known && !known.session.missedByImport) return
    const threadId = `external:${provider}:${session.id}`
    if (this.store.thread(threadId)) return
    this.store.saveProviderHistory(provider, threadId, session)
    this.#remember({ provider, threadId, session, loadedRevision: null })
  }

  /**
   * Whether a saved session was begun before an import looked through its project, as far as what
   * that left there says: the sessions it held back, and its copies of another app's chats, which
   * stand for the sessions those ran on. An unknown one from before was not listed then: older
   * builds did not see what Codex had compressed. It was not chosen, or a copy has its chat.
   * One that went on after the import is new here, however old its first message: a session forked
   * in the terminal takes the old messages along with their dates.
   *
   * `copied`: a copy has its chat. `unseen`: nobody was asked about it.
   */
  #missedByImport(provider: ProviderId, folders: ProjectFolders) {
    let held: Map<string, number> | undefined
    const heldBack = () => {
      const newest = new Map<string, number>()
      for (const { provider: from, session, loadedRevision, threadId } of this.#entries.values()) {
        if (from !== provider || session.internal || loadedRevision !== null) continue
        if (this.store.thread(threadId)) continue
        const project = folders.project(session.workspacePath)
        if (project !== undefined)
          newest.set(project, Math.max(newest.get(project) ?? 0, session.updatedAt))
      }
      return newest
    }
    const copies = new Map<string, StoredThread[]>()
    const until = new Map<string, number>()
    return ({ createdAt, updatedAt }: ProviderHistorySession, project: string) => {
      const newest = (held ??= heldBack()).get(project) ?? 0
      // Sessions are held back as an import adds their project. The date of one from another app
      // is that app's, so a session it does not cover can still be the one a copy stands for.
      const covered =
        createdAt <= newest &&
        updatedAt <= Math.max(newest, this.store.project(project)?.createdAt ?? 0)
      let imported = copies.get(project)
      if (!imported) {
        imported = this.store.threads(project).filter(({ id }) => id.startsWith('imported:'))
        copies.set(project, imported)
      }
      const copied = imported.some(({ id, lastActiveAt }) => {
        // One gone on with here since is newer than its import: its last imported message tells,
        // and is looked up only where it can matter.
        if (createdAt > lastActiveAt) return false
        const last = until.get(id) ?? this.store.importedUntil(id) ?? 0
        until.set(id, last)
        return createdAt <= last && updatedAt <= last + COPIED_SLACK_MS
      })
      return copied ? 'copied' : covered ? 'unseen' : undefined
    }
  }

  /**
   * Native child history is read on demand; it never starts or resumes an engine. `leftOut` is
   * told how many older items a very long conversation has. `agentId`: one agent of the workflow
   * the item shows, which must name it (`WorkflowAgent.transcriptId`).
   */
  async readSubagentTranscript(
    threadId: string,
    itemId: string,
    leftOut?: (items: number) => void,
    agentId?: string,
  ): Promise<Item[]> {
    const thread = this.store.thread(threadId)
    if (!thread) throw new Error('Thread not found')
    const stored = this.store.itemSnapshot(threadId, itemId)
    if (!stored?.subagent || stored.type !== 'tool_call' || stored.subagent.threadId) {
      throw new Error('Native subagent not found in this thread')
    }
    const item = agentId === undefined ? stored : ofWorkflow(stored, agentId)
    const registered = this.sources.find(({ provider }) => provider === thread.provider)
    if (this.#closed || !registered?.history.readSubagentTranscript) return []
    const namedAccount = thread.accountId !== undefined && thread.accountId !== DEFAULT_ACCOUNT_ID
    if (namedAccount && !this.hooks.accountHome) return []
    const accountHome = this.hooks.accountHome?.(threadId)
    if (namedAccount && accountHome === undefined) return []
    let source = registered.history
    if (accountHome !== undefined) {
      if (!registered.forAccount) return []
      const key = `${thread.provider}\0${accountHome}`
      let pending = this.#accountSources.get(key)
      if (!pending) {
        pending = registered.forAccount(accountHome).catch((error: unknown) => {
          this.#accountSources.delete(key)
          throw error
        })
        this.#accountSources.set(key, pending)
      }
      source = await pending
    }
    if (this.#closed || !source.readSubagentTranscript) return []
    const linked = this.#byThread.get(threadId)
    const session =
      accountHome === undefined && linked?.provider === thread.provider ? linked.session : undefined
    const id = thread.providerSessionId ?? session?.id
    if (!id) return []
    return source.readSubagentTranscript(
      session?.id === id
        ? session
        : {
            id,
            workspacePath: thread.worktreePath ?? thread.projectPath,
            title: thread.title,
            createdAt: thread.createdAt,
            updatedAt: thread.lastActiveAt,
            revision: '',
          },
      item,
      ...(leftOut ? ([leftOut] as const) : []),
    )
  }

  /**
   * Drops what links a chat to a provider's saved session, after the chat
   * moved to another provider. That session stays the chat's own (the store
   * keeps it as one the chat left), so a later scan neither imports nor reads it.
   */
  forget(threadId: string): void {
    const entry = this.#byThread.get(threadId)
    if (!entry) return
    this.#byThread.delete(threadId)
    this.#local.delete(threadId)
    this.#liveReads.delete(threadId)
    this.#ownTurns.delete(threadId)
    const key = `${entry.provider}:${entry.session.id}`
    if (this.#entries.get(key)?.threadId === threadId) this.#entries.delete(key)
  }

  /**
   * The chat each saved session belongs to: TasteCode's own chats by the session
   * they run on, and imported chats that moved to a session of their own by it.
   */
  #sessionThreads(provider: ProviderId, resolve: (id: string) => string) {
    const threads = new Map(
      this.store.nativeProviderThreads(provider).map((thread) => {
        const id = thread.providerSessionId ?? thread.id
        return [resolve(id), thread] as const
      }),
    )
    for (const thread of this.store.movedProviderThreads(provider, resolve)) {
      const id = resolve(thread.providerSessionId!)
      if (thread.id !== `external:${provider}:${id}` && !threads.has(id)) threads.set(id, thread)
    }
    return threads
  }

  #remember(entry: Imported): void {
    const previous = this.#entries.get(`${entry.provider}:${entry.session.id}`)
    if (previous && previous.threadId !== entry.threadId) this.#byThread.delete(previous.threadId)
    this.#entries.set(`${entry.provider}:${entry.session.id}`, entry)
    this.#byThread.set(entry.threadId, entry)
  }

  /**
   * Callbacks that let a source skip transcripts it listed before, also across
   * restarts: a cold Claude listing read 3 GB. `save` stores what the source
   * computed and, after a complete listing, forgets transcripts it no longer named.
   */
  #listing(provider: ProviderId) {
    const stored = this.#listings.get(provider) ?? this.store.providerHistoryMetadata(provider)
    this.#listings.set(provider, stored)
    const named = new Set<string>()
    const remembered = new Map<string, ProviderHistoryListing>()
    return {
      options: {
        cached: (locator, revision) => {
          named.add(locator)
          const entry = stored.get(locator)
          return entry?.revision === revision ? entry.session : undefined
        },
        remember: (locator, revision, session) => {
          named.add(locator)
          const entry = stored.get(locator)
          if (
            entry?.revision !== revision ||
            JSON.stringify(entry.session) !== JSON.stringify(session)
          )
            remembered.set(locator, { revision, session })
        },
      } satisfies ProviderHistoryListOptions,
      save: (complete: boolean) => {
        const forgotten = complete ? [...stored.keys()].filter((key) => !named.has(key)) : []
        if (!remembered.size && !forgotten.length) return
        try {
          this.store.saveProviderHistoryMetadata(provider, remembered, forgotten)
        } catch {
          // Unsaved listings are only read again after the next restart.
          this.hooks.log(`${provider} history metadata could not be saved`)
          return
        }
        for (const [locator, entry] of remembered) stored.set(locator, entry)
        for (const locator of forgotten) stored.delete(locator)
      },
    }
  }

  /** Resolves whether any chat changed, so a caller can poll less while nothing does. */
  refresh(): Promise<boolean> {
    if (this.#closed) return Promise.resolve(false)
    return (this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = undefined
    }))
  }

  async #refresh(): Promise<boolean> {
    let anyChanged = false
    await Promise.all(
      this.sources.map(async ({ provider, history, resumes }) => {
        try {
          const listing = this.#listing(provider)
          const sessions = await history.list(listing.options).then(
            (sessions) => {
              // A listing that closing cut short may have left transcripts out.
              listing.save(!this.#closed)
              // The app's own background writing, saved by a provider that saves everything.
              // Asked once: the default reads the environment again for every session.
              const temporary = os.tmpdir()
              return sessions.map((listed: SavedSession) => {
                const title = nameWithoutMemoryNote(nameWithoutContextNote(listed.title))
                const session = title === listed.title ? listed : { ...listed, title }
                return !session.internal && isBackgroundWorkspace(session.workspacePath, temporary)
                  ? { ...session, internal: true }
                  : session
              })
            },
            (error: unknown) => {
              listing.save(false)
              throw error
            },
          )
          this.#listed.set(provider, sessions)
          this.#listFailed.delete(provider)
          if (this.#closed || this.hooks.canImport?.() === false) return
          // Temporary sessions can close between scans, or disappear on restart.
          // Their durable marker must win even before discovery has seen a row.
          for (const entry of this.store.internalProviderHistories(provider)) {
            this.#remember({
              ...entry,
              session: {
                ...entry.session,
                id: history.resolveSessionId?.(entry.session.id) ?? entry.session.id,
              },
            })
          }
          // Nothing listed, so nothing below can import, repair or claim a chat.
          if (!sessions.length) return
          // Starting a provider and scanning its saved sessions can overlap. Resolve
          // ownership only after the scan, preferring native tasks over imported copies.
          const nativeThreads = this.#sessionThreads(
            provider,
            (id) => history.resolveSessionId?.(id) ?? id,
          )
          // Sessions chats ran on before they moved to another provider.
          const left = new Set(
            this.store
              .leftProviderSessions(provider)
              .map((id) => history.resolveSessionId?.(id) ?? id),
          )
          const resolve = (id: string) => history.resolveSessionId?.(id) ?? id
          const changed: string[] = []
          const imported: Imported[] = []
          const unused: string[] = []
          const repair = new Set<string>()
          for (const session of sessions) {
            if (!session.internal) continue
            const threadId = `external:${provider}:${session.id}`
            if (this.#internalWithoutCopy.has(threadId)) continue
            const thread = this.store.thread(threadId)
            if (!thread) this.#internalWithoutCopy.add(threadId)
            // Repair old read-only imports without touching native sessions or local replies.
            else if (
              !thread.worktreePath &&
              !this.hooks.isBusy(threadId) &&
              !this.store.queuedTurns(threadId).length &&
              !this.store.hasLocalHistory(threadId)
            ) {
              this.store.deleteThread(threadId)
              this.#byThread.delete(threadId)
              this.#internalWithoutCopy.add(threadId)
              changed.push(threadId)
            }
          }
          // TasteCode's own chats whose session the provider never reported to it: those
          // of a provider it cannot reopen sessions of, whose adapters did not report one.
          const listedIds = new Set(sessions.map((session) => session.id))
          const unlinked = (
            resumes === false ? this.store.nativeProviderThreads(provider) : []
          ).filter(
            (thread) =>
              thread.providerSessionId === undefined &&
              !listedIds.has(history.resolveSessionId?.(thread.id) ?? thread.id),
          )
          this.store.batchLifecycleUpdates(() => {
            const folders = new ProjectFolders(this.store)
            const missedByImport = this.#missedByImport(provider, folders)
            for (const session of sessions) {
              if (session.internal || !session.id || left.has(session.id)) continue
              if (!path.isAbsolute(session.workspacePath) || !Number.isFinite(session.createdAt))
                continue
              let native = nativeThreads.get(session.id)
              if (!native && !this.#entries.has(`${provider}:${session.id}`)) {
                native = unlinkedChat(unlinked, session, folders)
                if (native) {
                  // Linked from now on by the session, as a chat that reported it is.
                  unlinked.splice(unlinked.indexOf(native), 1)
                  this.store.setProviderSessionId(native.id, session.id)
                  nativeThreads.set(session.id, native)
                }
              }
              // An isolated chat runs its provider in a private worktree, but
              // belongs to the project it was started from.
              const projectPath = folders.project(native?.projectPath ?? session.workspacePath)
              if (projectPath === undefined) continue
              const key = `${provider}:${session.id}`
              const previous = this.#entries.get(key)
              if (previous?.session.internal) continue
              // It waits in the import list for somebody to choose it. An older build made it a
              // chat, which goes again unless a person did something with it. Then it is theirs
              // for good, also when the pin that says so is taken off again.
              let chosen = previous?.session.chosen
              if (session.startedByProgram && !native) {
                if (!previous || !this.store.thread(previous.threadId)) continue
                if (!this.#untouched(previous)) chosen = true
                else if (!this.#atWork(previous.threadId)) {
                  unused.push(previous.threadId)
                  continue
                }
              }
              const duplicateId = `external:${provider}:${session.id}`
              const duplicate = native && this.store.thread(duplicateId)
              if (
                duplicate &&
                (this.hooks.isBusy(duplicateId) || this.store.queuedTurns(duplicateId).length)
              )
                continue
              const repairing = Boolean(
                duplicate &&
                (!previous ||
                  previous.threadId !== native?.id ||
                  previous.loadedRevision !== session.revision ||
                  !this.store.hasLocalHistory(duplicateId)),
              )
              if (
                !repairing &&
                (!native || native.id === previous?.threadId) &&
                previous?.session.revision === session.revision &&
                previous.session.title === session.title &&
                previous.session.updatedAt === session.updatedAt
              ) {
                if (chosen && !previous.session.chosen) {
                  const entry = { ...previous, session: { ...previous.session, chosen } }
                  this.store.noteProviderSession(entry.threadId, entry.session)
                  imported.push(entry)
                }
                continue
              }
              // Retain a tombstone when a user deletes the local copy. One that only an import
              // had missed comes in once somebody goes on in it.
              if (
                previous &&
                !native &&
                !this.store.thread(previous.threadId) &&
                !(previous.session.missedByImport && session.updatedAt > previous.session.updatedAt)
              )
                continue
              const existing =
                native ?? (previous ? this.store.thread(previous.threadId) : undefined)
              if (existing?.ephemeral) {
                const internal = { ...session, internal: true }
                const gone = this.store.linkProviderHistory(
                  provider,
                  existing.id,
                  internal,
                  resolve,
                )
                for (const id of gone) left.add(resolve(id))
                imported.push({
                  provider,
                  threadId: existing.id,
                  session: internal,
                  loadedRevision: null,
                })
                continue
              }
              const missed = existing ? undefined : missedByImport(session, projectPath)
              if (missed) {
                // One with a copy stays out for good: the person removes or archives the copy,
                // and a later date, as after a rename, must not bring its chat back.
                this.holdBack(
                  provider,
                  missed === 'copied' ? session : { ...session, missedByImport: true },
                )
                continue
              }
              const threadId = existing?.id ?? `external:${provider}:${session.id}`
              if (!existing) {
                this.store.addProviderThread(threadId, provider, session, projectPath)
                this.#internalWithoutCopy.delete(threadId)
                if (resumes === false) this.store.rearmThreadHandover(threadId)
              } else if (
                (previous?.threadId === threadId &&
                  existing.title === previous.session.title &&
                  session.title) ||
                // The title taken from the chat's first prompt waited for this name.
                (session.named && this.store.provisionalTitle(threadId) !== undefined)
              ) {
                this.store.renameThread(threadId, session.title)
              }
              // A session run outside TasteCode keeps the access level it last ran with
              // there, until the chat has one of its own.
              if (session.approval && this.store.threadApproval(threadId) === undefined)
                this.store.setThreadApproval(threadId, session.approval)
              const saved: SavedSession = chosen ? { ...session, chosen } : session
              // An archived chat is imported closed, because its provider will
              // not resume it. Once unarchived there, it can be continued again.
              if (
                existing?.closedAt !== undefined &&
                threadId === duplicateId &&
                previous?.threadId === threadId &&
                previous.session.archived &&
                !session.archived
              ) {
                this.store.reopenThread(threadId)
              }
              const entry = {
                provider,
                threadId,
                session: saved,
                loadedRevision:
                  !repairing && previous?.threadId === threadId ? previous.loadedRevision : null,
              }
              // A chat that went on in a new session is linked to that one from now on. The
              // session it left is skipped from here on, also later in this listing.
              const gone = this.store.linkProviderHistory(provider, threadId, saved, resolve)
              for (const id of gone) left.add(resolve(id))
              imported.push(entry)
              changed.push(threadId)
              if (repairing) repair.add(threadId)
            }
          })
          for (const entry of imported) {
            // The session a chat went on from no longer leads to it, also in live polls.
            const before = this.#byThread.get(entry.threadId)
            if (before && before.session.id !== entry.session.id) {
              const key = `${before.provider}:${before.session.id}`
              if (this.#entries.get(key) === before) this.#entries.delete(key)
            }
            this.#remember(entry)
          }
          if (unused.length) {
            // What the listing brought in is saved and stays, whatever happens here.
            try {
              this.store.unlistThreads(unused)
              for (const threadId of unused) this.forget(threadId)
              changed.push(...unused)
            } catch {
              this.hooks.log(`${provider} history: unused chats could not be removed; will retry`)
            }
          }
          if (changed.length) {
            anyChanged = true
            this.hooks.changed(changed)
          }
          for (const threadId of repair) await this.load(threadId)
        } catch {
          this.#listFailed.add(provider)
          // Never log source content or paths from a malformed provider record.
          this.hooks.log(`${provider} history could not be refreshed; will retry`)
        } finally {
          this.#scanned.get(provider)?.settle()
        }
      }),
    )
    return anyChanged
  }

  #needsRead(entry: Imported): boolean {
    return entry.loadedRevision !== entry.session.revision || this.#liveReads.has(entry.threadId)
  }

  /**
   * The same for a turn that is about to start. Its agent has the session itself, so it does not
   * wait minutes for a long one to be read: that is called off, and goes on after the turn.
   */
  async loadForTurn(threadId: string): Promise<boolean> {
    const reading = this.load(threadId)
    if (await endsWithin(reading, TURN_WAIT_MS)) return reading
    this.#callsOff.get(threadId)?.abort()
    if (await endsWithin(reading, CALLED_OFF_WAIT_MS)) return reading
    this.#tellLater(threadId, reading)
    return false
  }

  /**
   * Reads what the chat's session saved since it was last read. `toShow`: only to show the
   * chat, for which its rows will do while it rests from the last read. Whatever has clients
   * ask again (a poll, a listing, the end of a read they did not wait for) ends up here, so
   * the rest is kept here; the next poll after it tells them that there is more.
   */
  async load(threadId: string, options: { toShow?: boolean } = {}): Promise<boolean> {
    if (this.#closed || this.hooks.isBusy(threadId)) return false
    this.#opened.add(threadId)
    const pending = this.#reading.get(threadId)
    if (pending) return pending
    let entry = this.#byThread.get(threadId)
    // Reads since a restore left out what it withdrew. Undone, all of the session is read again.
    const undone = this.store.undoneRestores(threadId)
    if (entry && undone !== (this.#undone.get(threadId) ?? 0)) {
      this.#undone.set(threadId, undone)
      this.#begun.delete(threadId)
      if (entry.loadedRevision !== null) entry.loadedRevision = ''
    }
    const thread = this.store.thread(threadId)
    // A session the chat has left since: its turns are already the chat's own.
    if (entry && thread && entry.provider !== thread.provider) {
      this.forget(threadId)
      return false
    }
    if (!entry || entry.session.internal || !thread || !this.#needsRead(entry)) return false
    if (options.toShow && this.#resting(threadId) && this.store.lastSeq(threadId) > 0) {
      this.#untold.add(threadId)
      return false
    }
    const provider = entry.provider
    const source = this.sources.find((source) => source.provider === provider)
    if (!source) return false
    const started = performance.now()
    const begun = this.#begun.get(threadId)
    // Not when the chat was removed and taken in anew, or runs on another session now.
    const goesOn =
      begun?.session === entry.session.id &&
      begun.loadedRevision === (entry.loadedRevision ?? '') &&
      this.store.hasImportedHistory(threadId)
    if (!goesOn) this.#begun.delete(threadId)
    const callOff = new AbortController()
    this.#callsOff.set(threadId, callOff)
    const reading = (async () => {
      let changed = false
      // Turns a move by an older build hid come back as the chat's own: before anything is
      // compared with the chat, and before a read changes the rows they are told apart by.
      await this.store.returnHiddenImportsOf(threadId)
      let reading = goesOn ? begun?.reading : undefined
      while (entry && (reading || this.#needsRead(entry))) {
        const current: Imported = entry
        const request = this.#liveReads.get(threadId)
        const noteLoaded = (revision: string) => {
          current.loadedRevision = revision
          // A listing puts a new entry in the place of one whose session has grown meanwhile.
          const listed = this.#byThread.get(threadId)
          if (listed?.session.id === current.session.id) listed.loadedRevision = revision
        }
        const markLoaded = () => {
          noteLoaded(current.session.revision)
          // A poll may have requested a newer fingerprint while this read was in flight.
          if (request && this.#liveReads.get(threadId) === request) this.#liveReads.delete(threadId)
        }
        const seq = this.store.lastSeq(threadId)
        let local = await this.#localEvents(threadId)
        const ours = { localTurnIds: startedTurnIds(local) }
        // After a chat's rows were taken over or its session changed, there is nothing to go on
        // from, and the session is read from its beginning again.
        const progress =
          reading || !current.loadedRevision
            ? undefined
            : this.store.providerHistoryProgress(threadId)
        const since = reading?.mark ?? progress?.mark
        let unreadable: string | undefined
        const read = await (
          source.history.readOn
            ? source.history.readOn(current.session, {
                ...ours,
                ...(since ? { since } : {}),
                signal: callOff.signal,
              })
            : source.history
                .read(current.session, ours)
                .then((events): ProviderHistoryRead => ({ events }))
        ).catch((error: unknown) => {
          if (callOff.signal.aborted) return undefined
          if (error instanceof Error && 'code' in error) {
            if (error.code === 'INCOMPLETE_PROVIDER_HISTORY') return undefined
            // Trying again would not help, so the person is told what is wrong with it.
            if (error.code === 'UNREADABLE_PROVIDER_HISTORY') {
              unreadable = error.message
              return undefined
            }
          }
          throw error
        })
        const events = read?.events
        if (
          this.#closed ||
          callOff.signal.aborted ||
          this.hooks.isBusy(threadId) ||
          !this.store.thread(threadId) ||
          !this.#byThread.has(threadId)
        )
          return changed
        // A listing linked the chat to another session while this read ran: the session
        // read is one the chat left, and its turns are the chat's own already.
        const linked = this.#byThread.get(threadId)!
        if (linked.provider !== provider) return changed
        if (linked.session.id !== current.session.id) {
          entry = linked
          reading = undefined
          continue
        }
        const duplicateId = `external:${provider}:${current.session.id}`
        if (
          duplicateId !== threadId &&
          (this.hooks.isBusy(duplicateId) || this.store.queuedTurns(duplicateId).length)
        )
          return changed
        // A poll can join an open started before the fingerprint changed.
        const pendingLiveRead = this.#liveReads.get(threadId)
        if (pendingLiveRead) pendingLiveRead.retry = events === undefined
        if (events === undefined) {
          // A native chat has local rows, and a successful import has saved rows.
          // Keep them until a complete read replaces them, even at the same revision.
          if (duplicateId !== threadId || current.loadedRevision !== null) return changed
        }
        if (!events?.length) {
          if (duplicateId === threadId) {
            if (current.loadedRevision === null)
              throw new Error(unreadable ?? 'Saved provider chat is unavailable; try again')
            // An imported chat whose file moved or was deleted still shows what was read
            // from it before. The revision stays unread, so the next open tries again.
            return changed
          }
          // A native chat keeps its own transcript; the copy only adds turns taken
          // outside TasteCode. A copy that is gone (Codex archived the session and
          // its rollout was deleted) must not keep the chat from opening. This
          // revision is not read again; a changed copy is.
          markLoaded()
          break
        }
        // A turn that finished during the read is local too; its echo must still be dropped.
        if (this.store.lastSeq(threadId) !== seq) local = await this.#localEvents(threadId)
        // A chat that continues another starts as a copy of that chat's saved
        // session. The turns from before it existed are the earlier chat's.
        const estimated = async (id: string): Promise<EstimatedTimes | undefined> =>
          source.history.timesEstimated
            ? {
                stored: await this.store.importedTimes(id),
                withdrawn: this.store.withdrawnPrompts(id),
                createdAt: current.session.createdAt,
                updatedAt: current.session.updatedAt,
              }
            : undefined
        // After the chat's own prompts were matched: that goes by how the provider saved them.
        const keepPictures = (rows: ProviderHistoryEntry[]) =>
          withKeptPictures(rows, this.hooks.attachmentsDir, (message) =>
            this.hooks.log(`[history] ${message}`),
          )
        if (!read?.later) {
          reading = undefined
          this.#begun.delete(threadId)
        }
        const { until } = read ?? {}
        const own = source.history.readOn !== undefined
        const prompts: MatchedPrompts = {
          own: new Set(reading?.prompts.own ?? (read?.later ? progress?.own : [])),
          matched: new Map(reading?.prompts.matched ?? (read?.later ? progress?.matched : [])),
        }
        const omitsAttachments =
          'omitsAttachments' in source.history &&
          (source.history as { omitsAttachments?: unknown }).omitsAttachments === true
        for (const id of read?.gone ?? []) prompts.own.delete(id)
        for (const [item, turn] of prompts.matched)
          if (read?.gone?.includes(turn)) prompts.matched.delete(item)
        /** What came late for a turn is no news to a chat that leaves the turn out. */
        const eventsFor = (id: string, saved: DomainEvent[]) => {
          const left = new Set(
            read?.known?.filter((turn) => !this.store.showsImportedTurn(id, `import:${turn}`)),
          )
          return left.size ? saved.filter((event) => !left.has(turnId(event) ?? '')) : saved
        }
        const matching = (id: string, found: MatchedPrompts): PromptMatching => ({
          found,
          until,
          // Read in full before, so there is no telling it from a prompt of ours any more.
          imported: (turn) =>
            read?.later === true &&
            !reading?.whole &&
            this.store.showsImportedTurn(id, `import:${turn}`),
        })
        const entries = await keepPictures(
          await importedEventsInSlices(
            eventsFor(
              threadId,
              thread.continuedFrom === undefined || duplicateId === threadId
                ? events
                : turnsSince(events, thread.createdAt),
            ),
            threadId,
            local,
            await estimated(threadId),
            omitsAttachments,
            own ? matching(threadId, prompts) : undefined,
          ),
        )
        // Work went on while this one was sliced: a turn began here, or the chat went.
        const proceed = () =>
          !this.#closed &&
          !callOff.signal.aborted &&
          !this.hooks.isBusy(threadId) &&
          this.store.undoneRestores(threadId) === undone &&
          this.store.thread(threadId) !== undefined &&
          this.#byThread.get(threadId)?.session.id === current.session.id
        if (!proceed()) return changed
        const openTurn = this.#openTurns.get(threadId)
        let reopened: string | undefined
        if (this.#elsewhere.has(threadId) && until === undefined) {
          const open = lastOpenTurn(entries.map(({ event }) => event))
          if (open) this.#openTurns.set(threadId, open)
          else this.#openTurns.delete(threadId)
          if (open !== openTurn) reopened = open
        }
        if (duplicateId !== threadId) await this.store.returnHiddenImportsOf(duplicateId)
        const duplicate =
          duplicateId !== threadId &&
          this.store.thread(duplicateId) !== undefined &&
          !this.hooks.isBusy(duplicateId) &&
          !this.store.queuedTurns(duplicateId).length
        const duplicateLocal = duplicate
          ? (await this.store.localHistory(duplicateId)).map(({ event }) => event)
          : []
        const mirror =
          duplicate &&
          !this.store.hasLocalHistory(duplicateId) &&
          !this.store.thread(duplicateId)?.worktreePath
        const incomplete =
          read !== undefined && (read.later || read.cut !== undefined || until !== undefined)
        // A chat that has nothing of the session yet can go on where a reading was cut short.
        const whole: Reading['whole'] =
          reading?.whole ??
          (incomplete && !read.later && (duplicate || this.store.hasImportedHistory(threadId))
            ? { kept: new Set<string>(), cut: new Set<string>(), said: [] }
            : undefined)
        const rows = reading?.rows ?? {}
        const part = incomplete ? { ...partOf(read, whole), rows } : undefined
        // The canonical merge records the loaded revision that stops later repairs,
        // so a duplicate holding real replies is repaired first.
        if (duplicate && !mirror) {
          const repaired = await this.store.mergeProviderHistoryInSlices(
            duplicateId,
            current.session.revision,
            await keepPictures(
              await importedEventsInSlices(
                eventsFor(duplicateId, events),
                duplicateId,
                [...local, ...duplicateLocal],
                await estimated(duplicateId),
                omitsAttachments,
                own
                  ? matching(duplicateId, {
                      own: new Set(prompts.own),
                      matched: new Map(prompts.matched),
                    })
                  : undefined,
              ),
            ),
            {
              part: part && { ...part, rows: undefined },
              proceed: () => proceed() && !this.hooks.isBusy(duplicateId),
            },
          )
          if (!repaired.finished) return changed
        }
        if (!proceed()) return changed
        // Which session the chat's rows are from shows in its prompts.
        const said = whole ? entries.filter(({ event }) => tellsSession(event)) : []
        if (
          current.loadedRevision === null &&
          until === undefined &&
          (whole || !read?.later) &&
          (await this.store.keepEarlierImports(
            threadId,
            whole ? [...whole.said, ...said] : entries,
            {
              words: shownWords,
              ...(whole
                ? { merged: new Set([...whole.kept, ...entries.map(({ key }) => key)]) }
                : {}),
              proceed,
            },
          ))
        )
          noteLoaded('')
        if (!proceed()) return changed
        // Not the listed revision before all of it was read.
        const revision =
          until === undefined ? current.session.revision : PART_READ + current.session.revision
        const merged = await this.store.mergeProviderHistoryInSlices(threadId, revision, entries, {
          openTurn: until === undefined ? openTurn : undefined,
          reopened,
          part,
          progress: read?.mark === undefined ? undefined : progressOf(read.mark, prompts),
          proceed,
        })
        changed = merged.changed || changed
        if (!merged.finished) return changed
        if (until !== undefined) {
          if (read?.mark === undefined || read.mark === since) return changed
          if (!whole) noteLoaded(revision)
          for (const { key } of entries) whole?.kept.add(key)
          for (const turn of part?.cut ?? []) whole?.cut.add(turn)
          whole?.said.push(...said)
          reading = { mark: read.mark, prompts, rows, ...(whole ? { whole } : {}) }
          if (whole)
            this.#begun.set(threadId, {
              reading,
              session: current.session.id,
              loadedRevision: current.loadedRevision ?? '',
            })
          entry = this.#byThread.get(threadId)
          continue
        }
        reading = undefined
        this.#begun.delete(threadId)
        markLoaded()
        if (duplicate) {
          // Only remove a read-only mirror after its real outside turns have been
          // imported successfully. Replies written in the duplicate remain intact.
          if (mirror) this.store.deleteThread(duplicateId)
          this.hooks.changed([threadId, duplicateId])
        }
        entry = this.#byThread.get(threadId)
        // A run elsewhere can save more, and a listing find it, during every read slower than
        // the poll gap. This read is over after one pass, unless the run started or ended
        // meanwhile; a later poll tells the clients about the rest.
        const asked = this.#liveReads.get(threadId)
        if (
          entry?.session.id === current.session.id &&
          this.#needsRead(entry) &&
          this.#elsewhere.has(threadId) &&
          (!asked || asked.grown)
        ) {
          this.#untold.add(threadId)
          break
        }
      }
      return changed
    })().finally(() => {
      this.#reading.delete(threadId)
      this.#callsOff.delete(threadId)
      const left = this.#byThread.get(threadId)
      if (
        left &&
        this.#needsRead(left) &&
        (callOff.signal.aborted ||
          (this.hooks.isBusy(threadId) &&
            (this.#begun.has(threadId) || left.loadedRevision?.startsWith(PART_READ))))
      )
        this.#unfinished.add(threadId)
      const ended = performance.now()
      if (this.#elsewhere.has(threadId))
        this.#lastReads.set(threadId, { ended, took: ended - started })
    })
    this.#reading.set(threadId, reading)
    return reading
  }

  /**
   * What a read has to know of the turns that ran here. Every part of a long session asks for
   * it, and so does the end of every turn, so only the rows since the last time are looked at.
   */
  async #localEvents(threadId: string): Promise<DomainEvent[]> {
    const seen = this.#local.get(threadId) ?? noLocalHistory()
    this.#local.delete(threadId)
    if (this.#local.size >= LOCAL_HISTORIES) this.#local.delete(this.#local.keys().next().value!)
    this.#local.set(threadId, seen)
    return (await this.store.localHistory(threadId, seen)).map(({ event }) => event)
  }

  async close(): Promise<void> {
    this.#closed = true
    for (const scan of this.#scanned.values()) scan.settle()
    // Sources are disposed before anything is awaited: that stops a read still running,
    // such as a worker reading a large transcript, which closing waited for until it was
    // done. Nothing a read or listing finds after this is merged.
    const disposed = this.sources.map(({ history }) => history.dispose?.())
    await Promise.allSettled([...disposed, this.#refreshing, ...this.#reading.values()])
    const accounts = await Promise.allSettled(this.#accountSources.values())
    await Promise.allSettled(
      accounts.map((result) =>
        result.status === 'fulfilled' ? result.value.dispose?.() : undefined,
      ),
    )
    this.#accountSources.clear()
  }
}

/** Whether it settles in that time, either way. */
async function endsWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((resolve) => (timer = setTimeout(resolve, ms, false)))
  const ended = work.then(
    () => true,
    () => true,
  )
  return Promise.race([ended, late]).finally(() => clearTimeout(timer))
}

/**
 * Which project saved folders belong to. Saved sessions share a few folders, and
 * the store does not cache a folder that is not a project.
 */
export class ProjectFolders {
  #known = new Map<string, string | undefined>()
  #aliases: Map<string, string[]> | undefined
  /** Each project's folder by device and file id, read once a folder needs it. */
  #identities: Map<string, string> | undefined

  constructor(private store: Store) {}

  project(folder: string): string | undefined {
    if (this.#known.has(folder)) return this.#known.get(folder)
    const spelled = savedFolder(folder)
    let project =
      this.store.project(folder)?.path ??
      (spelled === folder ? undefined : this.store.project(spelled)?.path)
    if (project === undefined) {
      // Providers may save the same folder with another case or separator.
      // Only the file system can say whether such a spelling is the same folder.
      if (!this.#aliases) {
        this.#aliases = new Map()
        for (const { path: stored } of this.store.projects()) {
          const spelling = folderSpelling(stored)
          this.#aliases.set(spelling, [...(this.#aliases.get(spelling) ?? []), stored])
        }
      }
      const candidates = this.#aliases.get(folderSpelling(folder))
      const identity = folderIdentity(folder)
      if (identity && candidates)
        project = candidates.find((candidate) => folderIdentity(candidate) === identity)
      // A folder that is gone has no identity; then only another spelling of the
      // same path counts, case aside where the file system ignores case.
      else project = candidates?.find((candidate) => folderKey(candidate) === folderKey(folder))
      // A link or a mount names a project's folder by another path altogether.
      if (project === undefined && identity) project = this.#byIdentity().get(identity)
    }
    this.#known.set(folder, project)
    return project
  }

  #byIdentity(): Map<string, string> {
    if (!this.#identities) {
      this.#identities = new Map()
      for (const { path: stored } of this.store.projects()) {
        const identity = folderIdentity(stored)
        if (identity && !this.#identities.has(identity)) this.#identities.set(identity, stored)
      }
    }
    return this.#identities
  }
}

/**
 * Adds a folder as a project. Another spelling of a folder already listed
 * (`E:/site`, `e:\site\`) is that project, not a second one.
 */
export function addProjectFolder(store: Store, folder: string, name?: string) {
  // A chat's private checkout is not a project: it is a copy of the one the chat is in.
  const owner = checkoutOwner(store, folder)
  if (owner) return store.addProject(owner.projectPath)
  return store.addProject(new ProjectFolders(store).project(folder) ?? folder, name)
}

function folderSpelling(folder: string): string {
  return path.resolve(savedFolder(folder)).toLowerCase()
}

/**
 * The spelling a folder is filed under. On Windows the same folder arrives as
 * `E:/work/site` (OpenCode), `\\?\E:\work\site` (Codex at times), with a
 * lowercase drive (CLIs started from VS Code) or with a trailing separator;
 * all of them become `E:\work\site`. Elsewhere a folder stays as saved. Case
 * beyond the drive letter is kept; folderKey compares without it.
 */
export function savedFolder(folder: string, platform = process.platform): string {
  if (platform !== 'win32') return folder
  const plain = folder.startsWith('\\\\?\\UNC\\')
    ? `\\\\${folder.slice(8)}`
    : folder.startsWith('\\\\?\\')
      ? folder.slice(4)
      : folder
  let spelled = path.win32.normalize(plain).replace(/^[a-z]:/, (drive) => drive.toUpperCase())
  const { root } = path.win32.parse(spelled)
  if (spelled.length > root.length) spelled = spelled.replace(/\\+$/, '')
  return spelled
}

/** Equal for two spellings of one folder path: on Windows also across letter case. */
export function folderKey(folder: string, platform = process.platform): string {
  const spelled = savedFolder(folder, platform)
  return platform === 'win32' ? spelled.toLowerCase() : spelled
}

/** Same device and file id; a missing folder has none. */
/**
 * Identities read lately. Every history refresh (each 15-120 s, per provider) asks again for
 * the folder of every session that is no project, and a stat of an unreachable network
 * folder blocks the event loop until it times out.
 */
const folderIdentities = new Map<string, { identity: string | undefined; at: number }>()
const FOLDER_IDENTITY_MS = 60_000

function folderIdentity(folder: string): string | undefined {
  const now = Date.now()
  const known = folderIdentities.get(folder)
  if (known && now - known.at < FOLDER_IDENTITY_MS) return known.identity
  let identity: string | undefined
  try {
    const stat = statSync(folder, { bigint: true })
    identity = stat.ino === 0n ? undefined : `${stat.dev}:${stat.ino}`
  } catch {
    identity = undefined
  }
  if (folderIdentities.size >= 4096) {
    for (const [stale, entry] of folderIdentities)
      if (now - entry.at >= FOLDER_IDENTITY_MS) folderIdentities.delete(stale)
  }
  folderIdentities.set(folder, { identity, at: now })
  return identity
}

/**
 * The last turn, when its reader could only end it as interrupted: the saved
 * transcript has no end for it, because it still runs elsewhere.
 */
function lastOpenTurn(events: DomainEvent[]): string | undefined {
  let turn: string | undefined
  let status: string | undefined
  for (const event of events) {
    if (event.type === 'turn.started') {
      turn = event.turn.id
      status = undefined
    } else if (event.type === 'turn.completed' && event.turnId === turn) status = event.status
  }
  return turn !== undefined && (status === undefined || status === 'interrupted') ? turn : undefined
}

/** History without the end its reader gave a turn that still runs elsewhere. */
export function withOpenTurn<T extends { event: DomainEvent }>(
  events: T[],
  turnId: string | undefined,
): T[] {
  if (turnId === undefined) return events
  return events.filter(({ event }) => !(event.type === 'turn.completed' && event.turnId === turnId))
}

/** How close a chat's start and its saved session's first prompt are for one to be the other. */
const UNLINKED_CHAT_MS = 2 * 60_000
/**
 * How long after TasteCode's own turn ended a session may still change by that turn: a
 * stopped provider process can write once more before its process tree kill lands.
 */
const OWN_TURN_SETTLE_MS = 10_000
/**
 * How long a chat that keeps growing elsewhere rests after a read, in lengths of that read:
 * reading it takes a fifth of the time at most, however long the chat is.
 */
const READ_REST = 4
/** The longest such a rest lasts, so a very long chat still moves on. */
const READ_REST_MAX_MS = 60_000
/**
 * The longest a provider counts a session written to last as still running (Antigravity's
 * and OpenCode's busy status). A turn no session showed for longer left nothing behind.
 */
const OWN_TURN_UNSEEN_MS = 30 * 60_000

/**
 * The chat TasteCode ran a saved session in, when the provider never told it the
 * session's id (Antigravity before 2026-11-24): the chat of that provider in the
 * same project that started closest to the session, within two minutes.
 */
function unlinkedChat(
  chats: StoredThread[],
  session: ProviderHistorySession,
  folders: ProjectFolders,
): StoredThread | undefined {
  const project = folders.project(session.workspacePath)
  let best: StoredThread | undefined
  for (const chat of chats) {
    if (project === undefined || chat.projectPath !== project) continue
    const apart = Math.abs(chat.createdAt - session.createdAt)
    if (apart > UNLINKED_CHAT_MS) continue
    if (!best || apart < Math.abs(best.createdAt - session.createdAt)) best = chat
  }
  return best
}

function startedTurnIds(events: DomainEvent[]): Set<string> {
  return new Set(events.flatMap((event) => (event.type === 'turn.started' ? [event.turn.id] : [])))
}

/** The events of turns that started at `since` or later, and those of no turn. */
function turnsSince(events: DomainEvent[], since: number): DomainEvent[] {
  const earlier = new Set(
    events.flatMap((event) =>
      event.type === 'turn.started' && event.turn.createdAt < since ? [event.turn.id] : [],
    ),
  )
  return events.filter((event) => {
    const id = turnId(event)
    return id === undefined || !earlier.has(id)
  })
}

/** What a read that is not all of the session says something about, in the chat's names. */
function partOf(read: ProviderHistoryRead, whole: Reading['whole']): ProviderHistoryPart {
  const named = (ids: readonly string[] | undefined) => (ids ?? []).map((id) => `import:${id}`)
  const cut = new Set(named(read.cut))
  const starts = read.events.flatMap((event) => (event.type === 'turn.started' ? [event.turn] : []))
  const turns = new Set(named(read.gone))
  for (const id of named(starts.map(({ id }) => id))) if (!cut.has(id)) turns.add(id)
  return {
    turns,
    cut: new Set([...cut, ...(whole?.cut ?? [])]),
    goneItems: new Set(named(read.goneItems).map((id) => `item:${id}`)),
    ...(whole
      ? {
          reading: {
            kept: whole.kept,
            from: starts.reduce((first, { createdAt }) => Math.min(first, createdAt), Infinity),
            until: read.until,
          },
        }
      : {}),
  }
}

function progressOf(mark: string, { own, matched }: MatchedPrompts): ProviderHistoryProgress {
  return {
    mark,
    own: [...own].slice(-REMEMBERED_PROMPTS),
    matched: [...matched].slice(-REMEMBERED_PROMPTS),
  }
}

/** Whether an entry can tell which session it is from. */
function tellsSession(event: DomainEvent): boolean {
  return (
    event.type === 'thread.started' ||
    (event.type === 'item.completed' && event.item.role === 'user')
  )
}

function turnId(event: DomainEvent): string | undefined {
  if (event.type === 'turn.started') return event.turn.id
  if (event.type === 'item.started' || event.type === 'item.completed') return event.item.turnId
  return 'turnId' in event ? event.turnId : undefined
}

/** For a source that saves no times: the ones the chat's rows have, and the chat's own. */
export type EstimatedTimes = {
  stored: ReadonlyMap<string, number>
  /** The prompts that restores took out of the chat, oldest first. */
  withdrawn: readonly Item[]
  createdAt: number
  updatedAt: number
}

/** Turns the chat ran itself that its session was seen to hold, and which of them has a prompt. */
type MatchedPrompts = {
  own: Set<string>
  /** By the prompt's id here, the saved turn. */
  matched: Map<string, string>
}
/**
 * For a session read in parts, whose others can hold what a prompt of ours belongs to. `found`
 * is what the parts before told, and takes what this one tells.
 */
type PromptMatching = {
  found: MatchedPrompts
  /** Where the next part begins. */
  until: number | undefined
  /** Whether the chat shows a saved turn as one from elsewhere. */
  imported(turn: string): boolean
}

/** A saved session's events as rows of the chat, without the turns the chat ran itself. */
export function importedEvents(
  events: DomainEvent[],
  threadId: string,
  local: DomainEvent[],
  estimated?: EstimatedTimes,
  omitsAttachments = false,
  matching?: PromptMatching,
): ProviderHistoryEntry[] {
  const steps = importSteps(events, threadId, local, estimated, omitsAttachments, matching)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** The same with other work in between; one saved session can hold 90,000 events. */
export async function importedEventsInSlices(
  events: DomainEvent[],
  threadId: string,
  local: DomainEvent[],
  estimated?: EstimatedTimes,
  omitsAttachments = false,
  matching?: PromptMatching,
): Promise<ProviderHistoryEntry[]> {
  const steps = importSteps(events, threadId, local, estimated, omitsAttachments, matching)
  for (;;) {
    const until = performance.now() + 8
    do {
      const step = steps.next()
      if (step.done) return step.value
    } while (performance.now() < until)
    await nextTurn()
  }
}

function* importSteps(
  events: DomainEvent[],
  threadId: string,
  local: DomainEvent[],
  estimated?: EstimatedTimes,
  omitsAttachments = false,
  matching?: PromptMatching,
): Generator<void, ProviderHistoryEntry[]> {
  const finalItems = new Map(
    projectHistoryItems(events.map((event, seq) => ({ seq, event }))).map((item) => [
      item.id,
      item,
    ]),
  )
  const seenItems = new Set<string>()
  events = events.flatMap((event): DomainEvent[] => {
    const id =
      event.type === 'item.started' || event.type === 'item.completed'
        ? event.item.id
        : event.type === 'item.delta'
          ? event.itemId
          : undefined
    if (!id) return [event]
    if (seenItems.has(id)) return []
    seenItems.add(id)
    const item = finalItems.get(id)
    return item ? [{ type: 'item.completed', item }] : []
  })
  yield
  // A queued prompt keeps its enqueue time for display, but the provider saw it
  // when its turn started; either moment can be the native row's time.
  const localTurnStarts = new Map(
    local.flatMap((event) =>
      event.type === 'turn.started' ? [[event.turn.id, event.turn.createdAt] as const] : [],
    ),
  )
  const localTurnEnds = new Map(
    local.flatMap((event) =>
      event.type === 'turn.completed' && event.completedAt !== undefined
        ? [[event.turnId, event.completedAt] as const]
        : [],
    ),
  )
  const localTurns = new Set(localTurnStarts.keys())
  const users = local.flatMap((event) =>
    (event.type === 'item.completed' || event.type === 'item.started') && event.item.role === 'user'
      ? [event.item]
      : [],
  )
  const echoed = new Set<string>()
  // A chat brought in from another app shows its saved prompts as rows of their own, so
  // there TasteCode's wrappers come off them. A chat run here keeps its provider rows
  // exactly as they were saved.
  const importedChat = threadId.startsWith('external:') || threadId.startsWith('imported:')
  for (const event of events) {
    const id = turnId(event)
    if (!id) continue
    if (localTurns.has(id)) {
      echoed.add(id)
      matching?.found.own.add(id)
    }
    // A Design phase prompt is the app's own instruction, and the local log already
    // shows that phase as Design activity. A provider such as Claude saves each phase
    // as a turn whose id matches no local turn.
    if (
      (event.type === 'item.completed' || event.type === 'item.started') &&
      event.item.role === 'user' &&
      isDesignPhasePrompt(withoutRestoreNotice(event.item.text))
    )
      echoed.add(id)
    // Nor did the user write the prompt that finished sub-agents sent, or a chat that went on
    // after a crash; the local log shows that turn already.
    if (
      !importedChat &&
      (event.type === 'item.completed' || event.type === 'item.started') &&
      event.item.role === 'user' &&
      event.item.text !== undefined &&
      (isSubagentWakePrompt(event.item.text) || isGoOnPrompt(event.item.text))
    )
      echoed.add(id)
  }
  const saved = events.flatMap((event) =>
    (event.type === 'item.completed' || event.type === 'item.started') &&
    event.item.role === 'user' &&
    !echoed.has(event.item.turnId)
      ? [event.item]
      : [],
  )
  /** When each turn of ours that the session saved too ran, by the saved turn's id. */
  const own = new Map<string, number>()
  if (estimated) {
    const mine = new Map(
      users.flatMap((item) => (echoed.has(item.turnId) ? [] : [[item.id, item] as const])),
    )
    const pairs = yield* samePromptsInOrder([...mine.values()], saved)
    for (const [item, native] of pairs) {
      echoed.add(native.turnId)
      own.set(
        native.turnId,
        Math.max(item.createdAt, localTurnStarts.get(item.turnId) ?? item.createdAt),
      )
    }
    for (const [id, startedAt] of localTurnStarts) if (echoed.has(id)) own.set(id, startedAt)
    const shown = (id: string) => estimated.stored.has(`start:import:${id}`)
    const { withdrawn, since } = withdrawnTurns(events, echoed)
    for (const id of withdrawn) if (!shown(id)) echoed.add(id)
    // Where no prompt of ours follows the restore, what it took out tells the withdrawn ones:
    // a turn from elsewhere by the id it had here, one of ours by its words.
    let last = 0
    for (const [item] of pairs) last = Math.max(last, item.createdAt)
    for (const item of users) if (echoed.has(item.turnId)) last = Math.max(last, item.createdAt)
    const taken = estimated.withdrawn.filter((item) => item.createdAt > last)
    if (taken.length) {
      const read = new Set(taken.map((item) => item.turnId))
      for (const id of since) if (!shown(id) && read.has(`import:${id}`)) echoed.add(id)
      const open = new Set(since.filter((id) => !shown(id) && !echoed.has(id)))
      const again = yield* samePromptsInOrder(
        taken.filter((item) => !item.turnId.startsWith('import:')),
        saved.filter((item) => open.has(item.turnId)),
      )
      for (const [, native] of again) echoed.add(native.turnId)
    }
  } else {
    const { own: held, matched: before } = matching?.found ?? {}
    const { until = Infinity } = matching ?? {}
    /** The next part can hold its turn: then it goes by that one's id, not by its words here. */
    const comesLater = (item: Item) => {
      const started = localTurnStarts.get(item.turnId) ?? item.createdAt
      return started >= until - 60_000 && (localTurnEnds.get(item.turnId) ?? Infinity) >= until
    }
    const offered = users.filter(
      (item) =>
        !echoed.has(item.turnId) &&
        !held?.has(item.turnId) &&
        (before?.has(item.id) || until === Infinity || !comesLater(item)),
    )
    const candidates = saved
      .flatMap((native) =>
        offered.flatMap((item) => {
          const known = before?.get(item.id)
          if (known !== undefined)
            return known === native.turnId
              ? [{ local: item.id, native: native.turnId, distance: -1 }]
              : []
          if (matching?.imported(native.turnId)) return []
          if (!sameUserMessage(item, native, omitsAttachments)) return []
          const started = localTurnStarts.get(item.turnId)
          const distance = Math.min(
            Math.abs(item.createdAt - native.createdAt),
            started === undefined ? Infinity : Math.abs(started - native.createdAt),
          )
          // Match prompts, not turns: a steer stays in the local turn it steered, while a
          // provider such as Claude saves it as a turn of its own.
          // An agent slow to start, or busy with a step as it is steered, saves the prompt long
          // after it was sent. While our turn runs, the same words are still that prompt.
          const ownRun =
            native.createdAt >= item.createdAt &&
            native.createdAt <= (localTurnEnds.get(item.turnId) ?? 0)
          return distance < 60_000 || ownRun
            ? [{ local: item.id, native: native.turnId, distance }]
            : []
        }),
      )
      .sort((a, b) => a.distance - b.distance)
    const matched = new Set<string>()
    for (const candidate of candidates) {
      if (matched.has(candidate.local) || echoed.has(candidate.native)) continue
      matched.add(candidate.local)
      echoed.add(candidate.native)
      before?.set(candidate.local, candidate.native)
    }
  }
  const moments: SavedMoment[] = []
  const undated: string[] = []
  const result = new Map<string, DomainEvent>()
  const usageCounts = new Map<string, number>()
  let currentTurn = ''
  for (const event of events) {
    yield
    const id = turnId(event)
    if (id) currentTurn = id
    if (event.type === 'turn.started' && own.has(event.turn.id))
      moments.push({ own: own.get(event.turn.id) })
    if (echoed.has(id ?? currentTurn) && event.type !== 'thread.started') continue
    // Historical permission requests must never become actionable approvals.
    if (
      event.type.startsWith('approval.') ||
      event.type.startsWith('user_input.') ||
      event.type === 'thread.error'
    )
      continue
    let mapped: DomainEvent = event
    if (event.type === 'thread.started')
      mapped = { ...event, thread: { ...event.thread, id: threadId } }
    else if (event.type === 'turn.started')
      mapped = { ...event, turn: { ...event.turn, id: `import:${event.turn.id}`, threadId } }
    else if (event.type === 'item.completed' || event.type === 'item.started')
      mapped = {
        type: 'item.completed',
        item: {
          ...event.item,
          // A chat that ran in TasteCode before saved our wrappers around the user's words, and
          // as a prompt what finished sub-agents, or a crash, sent by itself: a line, no message.
          ...(importedChat && event.item.role === 'user' && event.item.text !== undefined
            ? isSubagentWakePrompt(event.item.text)
              ? { type: 'notice' as const, role: undefined, text: SUBAGENTS_FINISHED_LINE }
              : isGoOnPrompt(event.item.text)
                ? { type: 'notice' as const, role: undefined, text: WENT_ON_LINE }
                : { text: shownWords(event.item.text) }
            : {}),
          id: `import:${event.item.id}`,
          turnId: `import:${event.item.turnId}`,
          // A saved snapshot has no live session to finish its background work.
          ...(event.item.subagent?.state === 'running'
            ? { subagent: { ...event.item.subagent, state: 'interrupted' } }
            : {}),
        },
      }
    else if (event.type === 'item.delta')
      mapped = { ...event, turnId: `import:${event.turnId}`, itemId: `import:${event.itemId}` }
    else if ('turnId' in event) mapped = { ...event, turnId: `import:${event.turnId}` }
    const key =
      mapped.type === 'usage.updated'
        ? `usage:${currentTurn}:${usageCounts.get(currentTurn) ?? 0}`
        : mapped.type === 'thread.started'
          ? 'thread'
          : mapped.type === 'turn.started'
            ? `start:${mapped.turn.id}`
            : mapped.type === 'item.completed' || mapped.type === 'item.started'
              ? `item:${mapped.item.id}`
              : 'turnId' in mapped
                ? `${mapped.type}:${mapped.turnId}`
                : `${mapped.type}:${createHash('sha256').update(JSON.stringify(mapped)).digest('hex')}`
    if (estimated && (mapped.type === 'turn.started' || mapped.type === 'item.completed')) {
      moments.push({ stored: estimated.stored.get(key) })
      undated[moments.length - 1] = key
    }
    result.set(key, mapped)
    if (mapped.type === 'usage.updated')
      usageCounts.set(currentTurn, (usageCounts.get(currentTurn) ?? 0) + 1)
  }
  if (estimated) {
    const times = settleTimes(moments, estimated)
    undated.forEach((key, index) => {
      const event = result.get(key)
      const createdAt = times[index]!
      if (event?.type === 'turn.started')
        result.set(key, { ...event, turn: { ...event.turn, createdAt } })
      else if (event?.type === 'item.completed')
        result.set(key, { ...event, item: { ...event.item, createdAt } })
    })
  }
  return [...result].map(([key, event]) => ({ key, event }))
}

/** Ids of saved turns. `since`: those after our last prompt, which can be withdrawn or new. */
type WithdrawnTurns = { withdrawn: string[]; since: string[] }

/**
 * The saved turns a restore took out of the chat, for a session that has no times to compare:
 * those between the last prompt of ours before the restore and the one sent after it, which
 * carries the note of it. A turn from elsewhere that the chat shows is among them when it was
 * read before a restore that was undone, or since.
 */
function withdrawnTurns(events: readonly DomainEvent[], ours: ReadonlySet<string>): WithdrawnTurns {
  const withdrawn: string[] = []
  let since: string[] = []
  for (const event of events) {
    if (event.type !== 'item.completed' || event.item.role !== 'user') continue
    if (!ours.has(event.item.turnId)) {
      since.push(event.item.turnId)
      continue
    }
    if (followsRestore(event.item)) withdrawn.push(...since)
    since = []
  }
  return { withdrawn, since }
}

function followsRestore(prompt: Item): boolean {
  return withoutRestoreNotice(prompt.text) !== prompt.text
}

/**
 * Pairs our own prompts with the saved ones for a session that has no times to compare: both
 * sides in their order, as many pairs as there can be. What is left of the saved ones was
 * written elsewhere, or withdrawn by a restore: a withdrawn prompt that was sent again is
 * saved twice, and the one with the note of the restore is ours.
 */
function* samePromptsInOrder(
  local: readonly Item[],
  saved: readonly Item[],
): Generator<void, Array<[local: Item, saved: Item]>> {
  const words = local.map((item) => item.text?.trim())
  const sent = saved.map((item) => promptTexts(item).map((text) => text?.trim()))
  const same = (mine: number, theirs: number) =>
    samePromptText(words[mine], sent[theirs]!) &&
    sameNamedFiles(local[mine]!.attachments ?? [], saved[theirs]!.attachments ?? [])
  const pairs: Array<[Item, Item]> = []
  const notes = saved.flatMap((item, index) => (followsRestore(item) ? [index] : []))
  // Mostly the chat ran here from its first prompt on, and nothing is left to compare.
  let first = 0
  while (!notes.length && first < local.length && first < saved.length && same(first, first)) {
    pairs.push([local[first]!, saved[first]!])
    first += 1
  }
  const rows = local.length - first
  const columns = saved.length - first
  if (rows === 0 || columns === 0) return pairs
  // One pair more counts for more than any choice among the noted prompts. Of those the later
  // one is ours; the last always is, as nothing was withdrawn since.
  const pair = (notes.length * (notes.length + 1)) / 2 + 1
  const worth = saved.map(() => pair)
  notes.forEach((index, nth) => (worth[index] = pair + nth + 1))
  if (notes.length) worth[notes.at(-1)!] = pair * (Math.min(rows, columns) + 1)
  // The most the prompts from each two on are worth.
  const most = Array.from({ length: rows + 1 }, () => new Float64Array(columns + 1))
  for (let row = rows - 1; row >= 0; row -= 1) {
    yield
    for (let column = columns - 1; column >= 0; column -= 1)
      most[row]![column] = Math.max(
        most[row + 1]![column]!,
        most[row]![column + 1]!,
        same(first + row, first + column)
          ? most[row + 1]![column + 1]! + worth[first + column]!
          : 0,
      )
  }
  for (let row = 0, column = 0; row < rows && column < columns;) {
    if (
      same(first + row, first + column) &&
      most[row]![column] === most[row + 1]![column + 1]! + worth[first + column]!
    ) {
      pairs.push([local[first + row]!, saved[first + column]!])
      row += 1
      column += 1
    } else if (most[row + 1]![column]! >= most[row]![column + 1]!) row += 1
    else column += 1
  }
  return pairs
}

function withoutRestoreNotice(text: string | undefined): string | undefined {
  const notice = text === undefined ? undefined : startingText(text, RESTORE_CONTEXT_NOTICES)
  return notice === undefined ? text : text?.slice(notice.length)
}

/**
 * A Design phase prompt: one with the phase notice, or a Design brief or the brief's
 * continuation with the user's answers, both sent bare (alone) before 2026-09-16.
 */
function isDesignPhasePrompt(text: string | undefined): boolean {
  return (
    text !== undefined &&
    (text.startsWith(DESIGN_PHASE_MARKER) ||
      startingText(text, BRIEFING_STARTS) !== undefined ||
      startingText(text, BRIEFING_CONTINUATION_STARTS) !== undefined)
  )
}

/** The first line of designBriefingPrompt since the 2026-08-14 rename, in every product name. */
const BRIEFING_STARTS = inEveryProductName(
  (name) => `You are running ${name} Design Briefing mode.\n`,
)
/** The first line of designBriefingContinuation since the 2026-08-14 rename, in every product name. */
const BRIEFING_CONTINUATION_STARTS = inEveryProductName(
  (name) => `Continue the ${name} Design Briefing using the answers below.\n`,
)

/** Exact plan-mode wrapper prepended for instructed-plan engines, in every product name. */
const PLAN_ONLY_NOTICES = inEveryProductName(
  (name) => `${name}${PLAN_ONLY_INSTRUCTION.slice(PRODUCT_NAME.length)}`,
)

const SYSTEM_INSTRUCTIONS_OPEN = '<system-instructions>\n'
const SYSTEM_INSTRUCTIONS_CLOSE = '\n</system-instructions>\n\n'

function withoutSystemInstructions(text: string | undefined): string | undefined {
  if (text === undefined || !text.startsWith(SYSTEM_INSTRUCTIONS_OPEN)) return text
  const close = text.indexOf(SYSTEM_INSTRUCTIONS_CLOSE, SYSTEM_INSTRUCTIONS_OPEN.length)
  return close === -1 ? text : text.slice(close + SYSTEM_INSTRUCTIONS_CLOSE.length)
}

function withoutPlanOnlyInstruction(text: string): string {
  const notice = startingText(text, PLAN_ONLY_NOTICES)
  return notice === undefined ? text : text.slice(notice.length)
}

/**
 * Known slash-command aliases a provider saves under their canonical command name
 * (e.g. Claude Code saves `/cost` and `/stats` as `/usage`).
 */
const SLASH_COMMAND_ALIASES = new Map<string, string>([
  ['/cost', '/usage'],
  ['/stats', '/usage'],
  ['/quit', '/exit'],
  ['/bye', '/exit'],
  ['/new', '/clear'],
  ['/reset', '/clear'],
  ['/bug', '/feedback'],
])

/**
 * Canonical form of a slash command prompt: collapses the separator between `/name` and its
 * arguments to a single space (matching how providers rebuild `<command-name>` + `<command-args>`)
 * and resolves known built-in aliases. Returns undefined for ordinary prose or filesystem paths.
 */
function normalizedSlashCommand(text: string | undefined): string | undefined {
  if (text === undefined) return undefined
  const trimmed = text.trim()
  const match = /^(\/[^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) return undefined
  const rawName = match[1]!
  if (rawName.indexOf('/', 1) !== -1) return undefined
  const name = SLASH_COMMAND_ALIASES.get(rawName.toLowerCase()) ?? rawName
  const args = match[2]?.trim()
  return args ? `${name} ${args}` : name
}

function samePromptText(
  local: string | undefined,
  candidates: ReadonlyArray<string | undefined>,
): boolean {
  if (candidates.includes(local)) return true
  const localCommand = normalizedSlashCommand(local)
  if (localCommand === undefined) return false
  return candidates.some((candidate) => normalizedSlashCommand(candidate) === localCommand)
}

/**
 * What an imported chat shows of a prompt TasteCode wrapped before sending it: the
 * user's words, or the request a not_design continuation carried. Only exact
 * prefixes and markers TasteCode writes are taken off, never user prose.
 */
function shownWords(text: string): string {
  let words = withoutSystemInstructions(text) ?? text
  words = withoutRestoreNotice(words) ?? words
  // A continued chat's first prompt carries the earlier conversation before the
  // user's words.
  words = withoutLostTasksNotice(withoutContinuationContext(words))
  // Sub-agent results the agent had not read go in front of the user's words.
  words = withoutUnreadSubagentResults(words)
  // Plan-only instruction prepended for engines whose plan mode is instructed.
  words = withoutPlanOnlyInstruction(words)
  // The Design follow-up envelope, matched by its whole text.
  const followUp = startingText(words, DESIGN_FOLLOW_UP_NOTICES)
  if (followUp !== undefined) words = words.slice(followUp.length)
  // What the person wants remembered; before it the context of the project, what the names picked
  // in it are, and the creative skills note of Creatify.
  words = withoutCreatifyNote(withoutPickedNote(withoutContextNote(withoutMemoryNote(words))))
  return designContinuationRequest(words) ?? words
}

/** designTaskContinuation's opening; the user's original request follows in its block. */
const CONTINUATION_START =
  'Design mode is now off. The preceding Design Briefing protocol, JSON-only format, and tool-free restrictions have ended.\n\n'
const CONTINUATION_REQUEST_OPEN = '\n<original-user-request>\n'
const CONTINUATION_REQUEST_CLOSE = '\n</original-user-request>'

/** The request a Design brief that answered not_design carries on as an ordinary turn. */
function designContinuationRequest(text: string): string | undefined {
  if (!text.startsWith(CONTINUATION_START)) return undefined
  const open = text.indexOf(CONTINUATION_REQUEST_OPEN)
  const close = text.lastIndexOf(CONTINUATION_REQUEST_CLOSE)
  return open !== -1 && close > open
    ? text.slice(open + CONTINUATION_REQUEST_OPEN.length, close)
    : undefined
}

function sameUserMessage(left: Item, right: Item, omitsAttachments = false): boolean {
  const expected = promptTexts(right)
  const prompt = left.text
  if (
    !samePromptText(prompt, expected) &&
    !(
      omitsAttachments &&
      prompt &&
      samePromptText(prompt.replace(/^(\s*)\$([^\s/][^\s]*)/, '$1/$2'), expected)
    )
  )
    return false
  const local = left.attachments ?? []
  const native = right.attachments ?? []
  if (omitsAttachments && native.length === 0) return true
  if (sameAttachments(local, native)) return true
  // A command expansion may put its pictures on a different row. Named files must still match.
  return (
    normalizedSlashCommand(prompt) !== undefined &&
    native.every((saved) => !saved.startsWith('data:')) &&
    sameNamedFiles(local, native)
  )
}

/** A saved prompt as it was saved, and as the user wrote it before TasteCode wrapped it. */
function promptTexts(right: Item): Array<string | undefined> {
  let text = withoutSystemInstructions(right.text)
  text = withoutRestoreNotice(text)
  // A continued chat's first prompt carries the earlier conversation before the
  // user's words; local history keeps only the words.
  if (text !== undefined) text = withoutLostTasksNotice(withoutContinuationContext(text))
  // Sub-agent results the agent had not read go in front of the user's words.
  if (text !== undefined) text = withoutUnreadSubagentResults(text)
  // Plan-only instruction prepended for engines whose plan mode is instructed.
  if (text !== undefined) text = withoutPlanOnlyInstruction(text)
  // Native logs contain our Design follow-up envelope; local history keeps only
  // the user's submission. Unwrap solely for echo matching, never arbitrary prose.
  if (text !== undefined && startingText(text, DESIGN_FOLLOW_UP_STARTS) !== undefined) {
    const marker = '\n\nUser request:\n'
    const start = text.indexOf(marker)
    if (start !== -1) text = text.slice(start + marker.length)
  }
  // The same for what stands behind the words: what the person wants remembered; before it the
  // context of the project, what the names picked in them are, and the creative skills note of a
  // prompt sent with Creatify on.
  if (text !== undefined)
    text = withoutCreatifyNote(withoutPickedNote(withoutContextNote(withoutMemoryNote(text))))
  return [right.text, text]
}

/** Every file the saved prompt names was attached here; a picture may be missing from it. */
function sameNamedFiles(local: readonly string[], native: readonly string[]): boolean {
  const unnamed = [...local]
  for (const saved of native) {
    if (saved.startsWith('data:')) continue
    const at = unnamed.indexOf(saved)
    if (at === -1) return false
    unnamed.splice(at, 1)
  }
  return unnamed.every(isPicture)
}

/**
 * A provider such as Claude saves an attached picture's bytes, not the path it came from,
 * and may keep pictures apart from the other files, so the order is the provider's own:
 * every saved path is one the prompt had, and each picture stands for one of the rest,
 * which has to be a picture too. Otherwise two prompts with the same words, one with a
 * text file and one with an image, would be taken for one and a turn would be dropped.
 * OpenCode saves the bytes of a PDF as well.
 */
function sameAttachments(local: readonly string[], native: readonly string[]): boolean {
  if (local.length !== native.length) return false
  const unmatched = [...local]
  let pictures = 0
  let documents = 0
  for (const saved of native) {
    if (saved.startsWith('data:')) {
      if (saved.startsWith('data:application/pdf')) documents += 1
      else pictures += 1
      continue
    }
    const at = unmatched.indexOf(saved)
    if (at === -1) return false
    unmatched.splice(at, 1)
  }
  return (
    unmatched.length === pictures + documents &&
    unmatched.filter(isPicture).length === pictures &&
    unmatched.filter((file) => /\.pdf$/i.test(file)).length === documents
  )
}

const PICTURE = /\.(?:png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?)$/i

function isPicture(attachment: string): boolean {
  return attachment.startsWith('data:image/') || PICTURE.test(attachment)
}

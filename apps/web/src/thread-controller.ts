import type { ApprovalMode, DataOf, DomainEvent, QueuedTurn } from '@harness/contracts'
import type { Transport } from './transport.js'
import { ThreadFrameStore } from './thread-frame-store.js'
import {
  appendUserMessage,
  emptyThread,
  prependCompleteHistory,
  prependOlderHistory,
  reduce,
  reduceEventLog,
  removeOptimisticMessage,
  type ThreadState,
} from './thread-store.js'
import {
  appendBackgroundThreadDelta,
  appendThreadDelta,
  drainPendingThreadDeltas,
  shouldDrainBackgroundDeltas,
  shouldRetainThreadTranscript,
  type PendingThreadDeltaBatch,
} from './thread-delta-buffer.js'
import {
  compactInactiveRunningThreadState,
  completePendingQueueRead,
  pruneInactiveQueueMetadata,
  pruneInactiveThreadStates,
  touchThreadState,
} from './thread-state-cache.js'
import { indexQueueItemIdsForChecks } from './workspace-idle.js'
import {
  NEW_CHAT_DRAFT_KEY,
  readComposerDraft,
  upsertComposerDraft,
  joinComposerDraft,
  moveComposerDraft,
  parseComposerDrafts,
  saveComposerDrafts,
  type ComposerDraft,
} from './composer-drafts.js'
import { ComposerDraftSlots } from './composer-draft-slots.js'

export type RecoverableDraft = { text: string; attachments: string[] }
export type PendingSubmission = RecoverableDraft & {
  id: string
  createdAt: number
  kind: 'turn' | 'queue' | 'steer'
  accepted: boolean
  indeterminate: boolean
  optimisticTurn?: NonNullable<ThreadState['activeTurn']>
  precedingTurnId?: string
}
type BufferedEvent = { seq: number | undefined; event: DomainEvent }
type QueueState = { items: QueuedTurn[]; canSteer: boolean }
type HistoryBase = { state: ThreadState; sequence: number | undefined }
type HistoryReads = {
  pending: number
  current?: { owner: symbol; base: HistoryBase; buffer: BufferedEvent[] }
}
/** `write` returns whether storage took the drafts. */
export type DraftStorage = { read(): string | null; write(drafts: string | undefined): boolean }
/**
 * A value saved beside the drafts that must describe the same state as the drafts on disk,
 * as the New chat draft's project does for the New chat slots. `write` saves it before the
 * drafts; the drafts it `keeps` are never set back to their saved versions; `undo` restores
 * its previous value when those drafts could not be saved after all.
 */
export type DraftCompanion = {
  keeps(key: string): boolean
  write(): boolean
  undo(): void
}
const DRAFT_SAVE_DELAY_MS = 300
/** A hidden window draws no frames; a structural change held for one is drawn after this. */
const HIDDEN_DRAW_DELAY_MS = 50
const BACKGROUND_COMPACTION_CHECK_CHARACTERS = 64 * 1024
/** Whole turns in the first page of a cold open; older turns load on demand. */
export const NEWEST_HISTORY_TURNS = 10
/** Whole turns per older page while scrolling up. */
export const OLDER_HISTORY_TURNS = 20
/** A visible transcript column. Column 0 is the only one without a split. */
export type PaneSlot = 0 | 1

/** Owns transcript, replay, submission, queue and draft lifetimes. React reads
 * snapshots and issues commands; streaming updates publish through the frame store
 * of the column that shows the chat. */
export class ThreadController {
  /** One frame store per visible column. A mounted transcript keeps its column's
   * store for life, so moving focus between columns never swaps a store under it. */
  readonly columns: readonly [ThreadFrameStore, ThreadFrameStore] = [
    new ThreadFrameStore(emptyThread),
    new ThreadFrameStore(emptyThread),
  ]
  #shown: [string | undefined, string | undefined] = [undefined, undefined]
  #focused: PaneSlot = 0
  #states = new Map<string, ThreadState>()
  #sequences = new Map<string, number>()
  #submissions = new Map<string, Map<string, PendingSubmission>>()
  #drafts: Map<string, ComposerDraft>
  #draftSave: ReturnType<typeof setTimeout> | undefined
  /** What the last successful save wrote. */
  #storedDrafts: ReadonlyMap<string, ComposerDraft>
  /** A companion value not yet saved together with its drafts. */
  #draftCompanion: DraftCompanion | undefined
  #histories = new Map<string, HistoryReads>()
  // Live cursors can cross a gap. Keep the last safe state and cursor together
  // until an authoritative replay succeeds, including across failed reads.
  #historyBases = new Map<string, HistoryBase>()
  #deltas = new Map<string, PendingThreadDeltaBatch>()
  #backgroundCharacters = new Map<string, number>()
  #queues = new Map<string, QueueState>()
  #localQueueRevisions = new Map<string, number>()
  #serverQueueRevisions = new Map<string, number>()
  #queueReads = new Map<string, number>()
  #recoveries = new Map<string, Set<object>>()
  #olderReads = new Map<string, { cursor: string; read: Promise<void> }>()
  /** The focused column's chat: the one App's single-chat state follows. */
  #activeId: string | undefined
  /** The other column's chat, streamed like the active one while it is shown. */
  #besideId: string | undefined
  /** The chat the focused column showed before its current one; kept for switching back. */
  #previousId: string | undefined
  #frame: number | undefined
  #hiddenDraw: ReturnType<typeof setTimeout> | undefined
  /** Per column: the chat whose reduced events the next frame still has to draw. */
  #owed: [string | undefined, string | undefined] = [undefined, undefined]
  /** Per column: its publish count when the chat was owed; anything drawn since already shows it. */
  #owedSince: [number, number] = [0, 0]
  #recoveryRevision = 0
  #partialThreadIds = { has: (id: string) => !this.#sequences.has(id) }
  draftOwner = NEW_CHAT_DRAFT_KEY

  constructor(
    private transport: Transport,
    private draftStorage?: DraftStorage | ComposerDraftSlots,
  ) {
    if (draftStorage instanceof ComposerDraftSlots) {
      this.#drafts = draftStorage.read()
      this.#storedDrafts = new Map()
      // The slots learn a moment after the read which of them this window owns. What was
      // edited meanwhile, or read from the old shared key, is saved then.
      draftStorage.whenReady(() => this.#writeDrafts())
    } else {
      this.#drafts = parseComposerDrafts(draftStorage?.read() ?? null)
      this.#storedDrafts = new Map(this.#drafts)
    }
    // An answer sent after an event must find that event drawn, as it did when
    // every structural event was published on arrival.
    transport.beforeAnswer?.(() => this.drawPending())
  }

  /** The focused column's frame store. */
  get frames(): ThreadFrameStore {
    return this.columns[this.#focused]
  }
  get focusedSlot(): PaneSlot {
    return this.#focused
  }
  /** Show `id` in the focused column. */
  activate(id: string | undefined): void {
    this.drawPending()
    const left = this.#shown[this.#focused]
    if (left !== undefined && left !== id) this.#previousId = left
    this.#shown[this.#focused] = id
    this.#activeId = id
  }
  /** The chat kept for switching back, whatever its size. */
  get previousId(): string | undefined {
    return this.#previousId
  }
  /**
   * A new chat got its server id: the same chat under its lasting name. Where
   * it is shown, or kept as the chat just left, the new id takes its place;
   * nobody left anything, so the chat kept for switching back stays kept.
   */
  replaceId(from: string, to: string): void {
    this.drawPending()
    if (this.#shown[0] === from) this.#shown[0] = to
    if (this.#shown[1] === from) this.#shown[1] = to
    if (this.#previousId === from) this.#previousId = to
    this.#syncVisible()
  }
  /**
   * The user closed a column. Its chat is now shown nowhere, so it is the
   * one just left, unless the other column shows it too.
   */
  leave(slot: PaneSlot): void {
    const id = this.#shown[slot]
    if (id !== undefined && id !== this.#shown[slot === 0 ? 1 : 0]) this.#previousId = id
    this.show(slot, undefined)
  }
  /** Show `id` in a column and publish what is cached for it there. */
  show(slot: PaneSlot, id: string | undefined): void {
    this.drawPending()
    this.#shown[slot] = id
    this.#syncVisible()
    if (id === undefined) {
      // A column nobody shows holds no chat. Its store lives as long as the
      // app, so the last transcript drawn there outlived the chat's eviction.
      this.columns[slot].publish(emptyThread)
      return
    }
    this.#backgroundCharacters.delete(id)
    this.columns[slot].publish(this.flush(id))
  }
  /** Move focus to a column; its chat becomes the active one. */
  focus(slot: PaneSlot): void {
    this.#focused = slot
    this.#syncVisible()
  }
  shown(slot: PaneSlot): string | undefined {
    return this.#shown[slot]
  }
  #syncVisible(): void {
    this.#activeId = this.#shown[this.#focused]
    this.#besideId = this.#shown[this.#focused === 0 ? 1 : 0]
  }
  /** True for a chat shown in either column. Hidden chats keep the lighter buffers. */
  isVisible(id: string): boolean {
    return id === this.#activeId || id === this.#besideId
  }
  /** The frame store of the column showing `id`, if one does. */
  storeFor(id: string): ThreadFrameStore | undefined {
    if (id === this.#shown[0]) return this.columns[0]
    if (id === this.#shown[1]) return this.columns[1]
    return undefined
  }
  /** Draw a state into the column showing its chat; a hidden chat is not drawn. */
  publish(id: string, state: ThreadState): void {
    this.storeFor(id)?.publish(state)
  }
  #besideIds(): ReadonlySet<string> | undefined {
    return this.#besideId === undefined ? undefined : new Set([this.#besideId])
  }
  snapshot(id: string): ThreadState | undefined {
    return this.#states.get(id)
  }
  update(id: string, state: ThreadState): void {
    this.#states.set(id, state)
  }
  discardSnapshot(id: string): void {
    this.#states.delete(id)
    this.#historyBases.delete(id)
  }
  cursor(id: string): number | undefined {
    return this.#sequences.get(id)
  }
  setCursor(id: string, sequence: number): void {
    this.#sequences.set(id, sequence)
  }
  touch(id: string): ThreadState | undefined {
    return touchThreadState(this.#states, id)
  }
  #releaseHistoryBuffer(id: string): void {
    const reads = this.#histories.get(id)
    if (reads) delete reads.current
  }
  invalidateHistory(id: string): void {
    this.#sequences.delete(id)
    this.#releaseHistoryBuffer(id)
    this.#historyBases.delete(id)
  }
  markHistoriesForRecovery(): void {
    for (const id of new Set([...this.#states.keys(), ...this.#histories.keys()])) {
      if (id.startsWith('pending:')) continue
      if (!this.#historyBases.has(id)) {
        const sequence = this.cursor(id)
        this.#historyBases.set(id, {
          state: sequence === undefined ? emptyThread : (this.snapshot(id) ?? emptyThread),
          sequence,
        })
      }
      // A read started before this gap cannot confirm the missing suffix.
      this.#releaseHistoryBuffer(id)
    }
  }
  historyRecoveryIds(): IterableIterator<string> {
    return this.#historyBases.keys()
  }
  resetBackground(id: string): void {
    this.#backgroundCharacters.delete(id)
  }
  pendingThreadIds(): IterableIterator<string> {
    return this.#submissions.keys()
  }
  hasPending(id: string): boolean {
    return this.#submissions.has(id)
  }
  submission(id: string, submissionId: string): Readonly<PendingSubmission> | undefined {
    return this.#submissions.get(id)?.get(submissionId)
  }
  updateSubmission(
    id: string,
    submissionId: string,
    updates: Partial<Pick<PendingSubmission, 'accepted' | 'indeterminate' | 'kind'>>,
  ): void {
    const current = this.submission(id, submissionId)
    if (current) this.#submissions.get(id)!.set(submissionId, { ...current, ...updates })
  }
  submit(id: string, submission: PendingSubmission): void {
    const pending = this.#submissions.get(id) ?? new Map()
    pending.set(submission.id, submission)
    this.#submissions.set(id, pending)
  }
  forgetSubmission(id: string, submissionId: string): void {
    const pending = this.#submissions.get(id)
    pending?.delete(submissionId)
    if (pending?.size === 0) this.#submissions.delete(id)
  }
  draft(key: string): ComposerDraft {
    return readComposerDraft(this.#drafts, key)
  }
  editDraft(key: string, patch: Partial<ComposerDraft>): ComposerDraft {
    const draft = upsertComposerDraft(this.#drafts, key, patch)
    this.#saveDraftsSoon()
    return draft
  }
  forgetDraft(key: string): void {
    if (this.#drafts.delete(key)) this.#saveDraftsSoon()
  }
  moveDraft(from: string, to: string): void {
    moveComposerDraft(this.#drafts, from, to)
    this.#saveDraftsSoon()
  }
  /** Like moveDraft, but a draft already under the target is kept in front of the moved one. */
  joinDraft(from: string, to: string): void {
    joinComposerDraft(this.#drafts, from, to)
    this.#saveDraftsSoon()
  }
  /**
   * Lets the draft slots take ownership. For the mounted app only: a controller React
   * built and discarded in a doubled render must not hold a window's locks.
   */
  claimDrafts(): void {
    if (this.draftStorage instanceof ComposerDraftSlots) this.draftStorage.claim()
  }
  flushDrafts(): void {
    if (this.#draftSave === undefined) return
    clearTimeout(this.#draftSave)
    this.#draftSave = undefined
    this.#writeDrafts()
  }
  /** Saves the drafts now, together with a value that must match them on disk. */
  saveDraftsWith(companion: DraftCompanion): void {
    this.#draftCompanion = companion
    if (this.#draftSave !== undefined) clearTimeout(this.#draftSave)
    this.#draftSave = undefined
    this.#writeDrafts()
  }
  #writeDrafts(): void {
    const storage = this.draftStorage
    if (!storage) return
    if (storage instanceof ComposerDraftSlots) {
      this.#writeDraftSlots(storage)
      return
    }
    const write = (drafts: string | undefined) => storage.write(drafts)
    const companion = this.#draftCompanion
    if (companion?.write()) {
      const saved = saveComposerDrafts(this.#drafts, this.#storedDrafts, write, (key) =>
        companion.keeps(key),
      )
      if (saved) {
        this.#storedDrafts = saved
        this.#draftCompanion = undefined
        return
      }
      companion.undo()
    }
    // A companion that could not be saved with its drafts leaves disk at the last pair that
    // matched: its drafts stay exactly as stored, and only the others are saved. One oversized
    // draft there never stops the rest; the next save tries the full set again.
    const drafts = companion
      ? new Map([
          ...[...this.#drafts].filter(([key]) => !companion.keeps(key)),
          ...[...this.#storedDrafts].filter(([key]) => companion.keeps(key)),
        ])
      : this.#drafts
    const saved = saveComposerDrafts(drafts, this.#storedDrafts, write)
    if (saved) this.#storedDrafts = saved
  }
  #writeDraftSlots(slots: ComposerDraftSlots): void {
    // Until the slots know what this window owns, nothing can be written; they call back.
    if (!slots.ready) {
      slots.claim()
      return
    }
    const companion = this.#draftCompanion
    if (!companion) {
      slots.save(this.#drafts)
      return
    }
    const keeps = (key: string) => companion.keeps(key)
    if (!companion.write()) {
      // Disk stays at the last pair that matched: its drafts are left as stored.
      slots.save(this.#drafts, undefined, keeps)
      return
    }
    // Its drafts are saved all or none, and the others either way. One oversized draft
    // among them takes the value back with it; the next save tries the pair again.
    if (slots.save(this.#drafts, keeps)) this.#draftCompanion = undefined
    else companion.undo()
  }
  #saveDraftsSoon(): void {
    if (!this.draftStorage) return
    this.#draftSave ??= setTimeout(() => this.flushDrafts(), DRAFT_SAVE_DELAY_MS)
  }
  recoverDraft(id: string, rejected: RecoverableDraft): ComposerDraft {
    const current = this.#drafts.get(id)
    return this.editDraft(id, {
      text: current?.text ? current.text + '\n\n' + rejected.text : rejected.text,
      attachments: [...new Set([...(current?.attachments ?? []), ...rejected.attachments])],
    })
  }
  get queues(): ReadonlyMap<string, QueueState> {
    return this.#queues
  }
  queue(id: string): QueueState | undefined {
    return this.#queues.get(id)
  }
  setQueue(id: string, state: QueueState, source: 'local' | 'server' | 'read' = 'read'): void {
    this.#queues.set(id, state)
    if (source !== 'read') {
      const revisions = source === 'local' ? this.#localQueueRevisions : this.#serverQueueRevisions
      revisions.set(id, (revisions.get(id) ?? 0) + 1)
    }
  }
  queueRevision(id: string, source: 'local' | 'server'): number {
    return (
      (source === 'local' ? this.#localQueueRevisions : this.#serverQueueRevisions).get(id) ?? 0
    )
  }
  beginQueueRead(id: string): void {
    this.#queueReads.set(id, (this.#queueReads.get(id) ?? 0) + 1)
  }
  finishQueueRead(id: string): boolean {
    return completePendingQueueRead(this.#queueReads, id)
  }
  beginRecovery(): number {
    return ++this.#recoveryRevision
  }
  isCurrentRecovery(revision: number): boolean {
    return revision === this.#recoveryRevision
  }

  async recoverThread(
    id: string,
    revision: number,
    isProtected: (id: string) => boolean,
    retry = true,
  ): Promise<
    | {
        history: ThreadState | undefined
        approval?: ApprovalMode | undefined
        state: QueueState
        previousItems: QueuedTurn[]
      }
    | undefined
  > {
    const owner = {}
    const owners = this.#recoveries.get(id) ?? new Set<object>()
    owners.add(owner)
    this.#recoveries.set(id, owners)
    const history = this.loadHistory(id, this.cursor(id))
      .catch(() => undefined)
      .finally(() => this.prune(isProtected))
    this.beginQueueRead(id)
    const localRevision = this.queueRevision(id, 'local')
    const serverRevision = this.queueRevision(id, 'server')
    try {
      const state = await this.transport.request('thread.queue', { threadId: id })
      const loaded = await history
      if (!this.isCurrentRecovery(revision) || this.#recoveries.get(id) !== owners) return
      if (
        this.queueRevision(id, 'local') !== localRevision ||
        this.queueRevision(id, 'server') !== serverRevision
      ) {
        return retry ? this.recoverThread(id, revision, isProtected, false) : undefined
      }
      const previousItems = this.queue(id)?.items ?? []
      this.setQueue(id, state)
      return { history: loaded?.authority, approval: loaded?.approval, state, previousItems }
    } catch {
      return undefined
    } finally {
      owners.delete(owner)
      if (this.#recoveries.get(id) === owners) {
        if (owners.size === 0) this.#recoveries.delete(id)
        if (this.finishQueueRead(id)) this.pruneQueues(isProtected)
      }
    }
  }

  isProtected(id: string): boolean {
    const state = this.snapshot(id)
    return (
      this.hasPending(id) ||
      this.#deltas.has(id) ||
      this.#histories.has(id) ||
      (this.queue(id)?.items.length ?? 0) > 0 ||
      (state?.approvals.length ?? 0) > 0 ||
      (state?.userInputs.length ?? 0) > 0
    )
  }
  prune(isProtected: (id: string) => boolean): void {
    for (const id of this.#deltas.keys())
      if (!this.isVisible(id)) this.flush(id, () => isProtected(id))
    const evicted = pruneInactiveThreadStates(this.#states, this.#sequences, {
      activeId: this.#activeId,
      previousId: this.#previousId,
      protectedIds: this.#besideIds(),
      isProtected,
      isPartial: (id) => !this.#sequences.has(id),
      onCompact: (id) => this.#releaseCompactedHistory(id),
    })
    for (const id of evicted) this.#historyBases.delete(id)
  }
  pruneQueues(isProtected: (id: string) => boolean): void {
    pruneInactiveQueueMetadata(
      this.#queues,
      this.#localQueueRevisions,
      this.#serverQueueRevisions,
      this.#queueReads,
      { activeId: this.#activeId, protectedIds: this.#besideIds(), isProtected },
    )
  }
  compact(id: string, protectedState: boolean): boolean {
    const compacted = compactInactiveRunningThreadState(this.#states, this.#sequences, id, {
      activeId: this.#activeId,
      protected: protectedState || id === this.#besideId,
    })
    if (compacted) this.#releaseCompactedHistory(id)
    return compacted
  }
  #releaseCompactedHistory(id: string): void {
    this.#backgroundCharacters.delete(id)
    if (this.#historyBases.has(id))
      this.#historyBases.set(id, { state: emptyThread, sequence: undefined })
  }
  forget(id: string): void {
    this.drawPending()
    if (this.#previousId === id) this.#previousId = undefined
    this.#states.delete(id)
    this.#sequences.delete(id)
    this.#submissions.delete(id)
    this.#deltas.delete(id)
    this.#backgroundCharacters.delete(id)
    this.#releaseHistoryBuffer(id)
    this.#historyBases.delete(id)
    this.#histories.delete(id)
    this.#queues.delete(id)
    this.#localQueueRevisions.delete(id)
    this.#serverQueueRevisions.delete(id)
    this.#queueReads.delete(id)
    this.#recoveries.delete(id)
    this.#olderReads.delete(id)
  }
  flush(id: string, protectedState: () => boolean = () => this.isProtected(id)): ThreadState {
    const pending = this.#deltas.get(id)
    const current = this.snapshot(id) ?? emptyThread
    if (!pending?.events.length) return current
    const next = drainPendingThreadDeltas(this.#states, this.#deltas, this.#sequences, id)
    if (!this.isVisible(id)) {
      const characters = (this.#backgroundCharacters.get(id) ?? 0) + pending.textLength
      if (characters >= BACKGROUND_COMPACTION_CHECK_CHARACTERS) {
        const compacted = this.compact(id, protectedState())
        if (compacted) {
          return this.snapshot(id) ?? next
        }
      }
      this.#backgroundCharacters.set(id, characters % BACKGROUND_COMPACTION_CHECK_CHARACTERS)
    }
    return next
  }
  receive(
    { threadId: id, event, seq }: DataOf<'thread.event'>,
    isProtected: (id: string) => boolean,
  ): ThreadState | undefined {
    const sequence = this.cursor(id)
    const pending = this.#deltas.get(id)
    if (
      seq !== undefined &&
      sequence !== undefined &&
      seq <= Math.max(sequence, pending?.sequence ?? sequence)
    )
      return
    if (seq === undefined) this.#sequences.delete(id)
    this.#histories.get(id)?.current?.buffer.push({ seq, event })
    if (event.type === 'item.delta') {
      // The per-delta path: one comparison more than a single column needed.
      const visible = id === this.#activeId || id === this.#besideId
      if (!visible && !shouldRetainThreadTranscript(id, this.#activeId, this.#partialThreadIds)) {
        this.#deltas.delete(id)
        return
      }
      const cursor = seq !== undefined && sequence !== undefined ? seq : undefined
      const next = visible
        ? appendThreadDelta(pending, event, cursor)
        : appendBackgroundThreadDelta(pending, event, cursor)
      this.#deltas.set(id, next)
      if (visible) this.#frame ??= requestAnimationFrame(this.#drawFrame)
      else if (shouldDrainBackgroundDeltas(next)) this.flush(id, () => isProtected(id))
      return
    }
    const next = reduce(
      this.flush(id, () => isProtected(id)),
      event,
    )
    this.update(id, next)
    // The flush can compact a background thread and drop its cursor on purpose;
    // the next selection must then replay it in full, not just a suffix.
    const flushed = this.cursor(id)
    if (seq !== undefined && sequence !== undefined && flushed !== undefined)
      this.setCursor(id, Math.max(flushed, seq))
    if (
      (event.type === 'item.started' || event.type === 'item.completed') &&
      event.item.role === 'user'
    )
      this.forgetSubmission(id, event.item.id)
    const slot = id === this.#shown[0] ? 0 : id === this.#shown[1] ? 1 : undefined
    if (slot !== undefined) {
      // A burst of tool steps is two structural events a step. Drawing each on
      // arrival rendered App and the transcript once per event; the state above
      // is current at once, and the columns draw it with the next frame.
      this.#owed[slot] = id
      this.#owedSince[slot] = this.columns[slot].publishes
      this.#frame ??= requestAnimationFrame(this.#drawFrame)
      this.#hiddenDraw ??= setTimeout(this.#drawHidden, HIDDEN_DRAW_DELAY_MS)
    } else if (event.type === 'item.started' || event.type === 'item.completed') {
      // Completed tool payloads can be large even when all their deltas were
      // dropped from a partial background transcript. Bound those stores too.
      this.prune(isProtected)
    }
    return next
  }
  /**
   * Draw the structural changes the next frame still owes, now. For whoever
   * reads a column store, or sets state that must agree with it, in the same
   * task as an event. Streamed text keeps waiting for its frame.
   */
  drawPending(): void {
    if (this.#owed[0] === undefined && this.#owed[1] === undefined) return
    this.#drawOwed(0)
    this.#drawOwed(1)
    clearTimeout(this.#hiddenDraw)
    this.#hiddenDraw = undefined
    if (this.#frame === undefined) return
    for (const id of this.#shown) if (id !== undefined && this.#deltas.has(id)) return
    cancelAnimationFrame(this.#frame)
    this.#frame = undefined
  }
  #drawOwed(slot: PaneSlot): void {
    const id = this.#owed[slot]
    if (id === undefined) return
    this.#owed[slot] = undefined
    const store = this.columns[slot]
    // A publish since then drew a state that already held the events, or blanked
    // the column on purpose; a chat forgotten since has nothing left to draw.
    if (store.publishes !== this.#owedSince[slot] || !this.#states.has(id)) return
    store.publish(this.flush(id))
  }
  #drawFrame = (): void => {
    this.#frame = undefined
    this.#drawColumns()
  }
  #drawHidden = (): void => {
    this.#hiddenDraw = undefined
    this.#drawColumns()
  }
  /** One animation frame draws every visible column that has events or streamed text waiting. */
  #drawColumns(): void {
    // Whichever of the frame and the hidden-window timer comes first draws; the other is dropped.
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame)
    clearTimeout(this.#hiddenDraw)
    this.#frame = undefined
    this.#hiddenDraw = undefined
    // A listener that throws in one column must not leave the other owed with no frame asked for.
    let failure: { error: unknown } | undefined
    for (const slot of [0, 1] as const) {
      try {
        this.#drawOwed(slot)
        const id = this.#shown[slot]
        if (id !== undefined && this.#deltas.has(id)) this.columns[slot].publish(this.flush(id))
      } catch (error) {
        failure ??= { error }
      }
    }
    if (failure) throw failure.error
  }
  suspend(): void {
    this.drawPending()
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame)
    this.#frame = undefined
    for (const id of this.#deltas.keys()) this.flush(id)
    this.beginRecovery()
    for (const id of this.#histories.keys()) this.#releaseHistoryBuffer(id)
  }
  async loadHistory(
    id: string,
    afterSeq?: number,
  ): Promise<
    | { visible: ThreadState; authority: ThreadState; approval?: ApprovalMode | undefined }
    | undefined
  > {
    if (afterSeq === undefined) {
      this.#sequences.delete(id)
      this.#historyBases.set(id, { state: emptyThread, sequence: undefined })
    } else if (!this.#historyBases.has(id)) {
      this.#historyBases.set(id, { state: this.snapshot(id) ?? emptyThread, sequence: afterSeq })
    }
    const owner = Symbol()
    const reads: HistoryReads = this.#histories.get(id) ?? { pending: 0 }
    reads.pending += 1
    reads.current = { owner, base: this.#historyBases.get(id)!, buffer: [] }
    afterSeq = reads.current.base.sequence
    this.#histories.set(id, reads)
    try {
      const { events, running, runningElsewhere, approval, reset, page } =
        await this.transport.request(
          'thread.history',
          afterSeq === undefined
            ? { threadId: id, page: { turnLimit: NEWEST_HISTORY_TURNS } }
            : { threadId: id, afterSeq },
        )
      if (reads.current?.owner !== owner) return
      const { base, buffer } = reads.current
      if (reset) afterSeq = undefined
      const restored = reduceEventLog(reset ? emptyThread : base.state, events, afterSeq)
      // A server without paging answers with the whole history and no page.
      const paged = page?.olderCursor ? { ...restored, olderCursor: page.olderCursor } : restored
      const lastSeq = page?.snapshotSeq ?? events.at(-1)?.seq ?? afterSeq ?? 0
      // A turn running in the provider's CLI or app shows as running, but is not this app's.
      const elsewhere = !running && runningElsewhere === true
      const { elsewhere: _wasElsewhere, ...history } = paged
      const replayed = reduceEventLog(
        {
          ...history,
          running: running || elsewhere,
          activeTurn: running || elsewhere ? paged.activeTurn : undefined,
          ...(elsewhere ? { elsewhere: true as const } : {}),
        },
        buffer,
        lastSeq,
      )
      // A confirmed unresolved request may be retried after a lost answer reply.
      // Live deltas and failed/stale history reads must keep its identity stable.
      const live = replayed.userInputs.length
        ? { ...replayed, userInputs: replayed.userInputs.map((request) => ({ ...request })) }
        : replayed
      if (buffer.some((entry) => entry.seq === undefined)) this.#sequences.delete(id)
      else
        this.setCursor(
          id,
          buffer.reduce((latest, entry) => Math.max(latest, entry.seq ?? latest), lastSeq),
        )
      const visible = this.#preserveSubmissions(id, live)
      this.#deltas.delete(id)
      this.update(id, visible)
      this.#historyBases.delete(id)
      this.publish(id, visible)
      if (afterSeq === undefined) return { visible, authority: live, approval }
      const suffix = reduceEventLog(reduceEventLog(emptyThread, events), buffer, lastSeq)
      const crossedBoundary = [...events, ...buffer].some(
        ({ event }) => event.type === 'turn.started' || event.type === 'turn.completed',
      )
      return {
        visible,
        authority: { ...live, activeTurn: crossedBoundary ? suffix.activeTurn : live.activeTurn },
        approval,
      }
    } finally {
      if (reads.current?.owner === owner) delete reads.current
      reads.pending -= 1
      if (reads.pending === 0 && this.#histories.get(id) === reads) this.#histories.delete(id)
    }
  }
  /** Load the page above the loaded transcript; callers for one cursor share a read. */
  loadOlderHistory(id: string, turnLimit = OLDER_HISTORY_TURNS): Promise<void> {
    const cursor = this.snapshot(id)?.olderCursor
    if (!cursor) return Promise.resolve()
    const pending = this.#olderReads.get(id)
    if (pending?.cursor === cursor) return pending.read
    const read = this.#readOlderHistory(id, cursor, turnLimit).finally(() => {
      if (this.#olderReads.get(id)?.read === read) this.#olderReads.delete(id)
    })
    this.#olderReads.set(id, { cursor, read })
    return read
  }
  async #readOlderHistory(id: string, cursor: string, turnLimit: number): Promise<void> {
    const { events, reset, page } = await this.transport.request('thread.history', {
      threadId: id,
      page: { before: cursor, turnLimit },
    })
    // A reload, restore or eviction replaced the rows this cursor pointed above.
    if (this.snapshot(id)?.olderCursor !== cursor) return
    if (reset) {
      this.invalidateHistory(id)
      await this.loadHistory(id)
      return
    }
    const current = this.flush(id)
    // Flushing can compact a background thread, which drops its rows and cursor.
    if (current.olderCursor !== cursor) return
    const olderCursor = page?.olderCursor ?? null
    // A recovery read in flight replays onto its base; keep the page there too.
    const base = this.#historyBases.get(id)
    if (base?.state.olderCursor === cursor)
      base.state = prependOlderHistory(base.state, events, olderCursor)
    const next = prependOlderHistory(current, events, olderCursor)
    this.update(id, next)
    this.publish(id, next)
  }
  /**
   * Load every turn above the loaded transcript in one unpaged read, for find
   * and search jumps. Loaded rows keep their live state, so nothing streamed
   * meanwhile needs replaying, and older pages landing first only leave fewer
   * rows to add. An aborted read is dropped. A history that no longer matches
   * the loaded rows reopens the thread and rejects.
   */
  async loadCompleteHistory(id: string, signal?: AbortSignal): Promise<void> {
    if (!this.snapshot(id)?.olderCursor) return
    const { events } = await this.transport.request('thread.history', { threadId: id })
    if (signal?.aborted || !this.snapshot(id)?.olderCursor) return
    const current = this.flush(id)
    // Flushing can compact a background thread, which drops its rows and cursor.
    if (!current.olderCursor) return
    const next = prependCompleteHistory(current, events)
    if (!next) {
      // The loaded rows no longer match the server's. Reopening adds nothing
      // older, so the caller must not count this read as done.
      this.invalidateHistory(id)
      await this.loadHistory(id)
      throw new Error('thread history changed while reading it')
    }
    // A recovery read in flight replays onto its base; complete it there too.
    const base = this.#historyBases.get(id)
    if (base?.state.olderCursor)
      base.state = prependCompleteHistory(base.state, events) ?? base.state
    this.update(id, next)
    this.publish(id, next)
  }
  settleSubmissions(id: string, items: QueuedTurn[], snapshot?: ThreadState): PendingSubmission[] {
    const pending = this.#submissions.get(id)
    if (!pending) return []
    const queuedIds = indexQueueItemIdsForChecks(items, pending.size * 2)
    const queued = (key: string) => queuedIds?.has(key) ?? items.some((item) => item.id === key)
    let next = this.snapshot(id) ?? emptyThread
    const rejected: PendingSubmission[] = []
    for (const submission of pending.values()) {
      const durable = next.items.some((item) => item.id === submission.id && item.turnId !== '')
      if (durable || queued(submission.id)) {
        pending.delete(submission.id)
        if (queued(submission.id) && submission.kind !== 'queue')
          next = removePendingSubmission(next, submission)
      } else if (
        submission.indeterminate &&
        !submission.accepted &&
        snapshot !== undefined &&
        (!snapshot.running ||
          (submission.kind !== 'turn' &&
            snapshot.activeTurn?.id !== undefined &&
            snapshot.activeTurn.id === submission.precedingTurnId))
      ) {
        pending.delete(submission.id)
        next = removePendingSubmission(next, submission)
        rejected.push(submission)
      }
    }
    if (pending.size === 0) this.#submissions.delete(id)
    this.update(id, next)
    return rejected
  }
  #preserveSubmissions(id: string, state: ThreadState): ThreadState {
    const pending = this.#submissions.get(id)
    if (!pending) return state
    let next = state
    for (const submission of pending.values()) {
      const existing = next.items.find((item) => item.id === submission.id)
      if (existing) {
        if (existing.turnId !== '') pending.delete(submission.id)
        continue
      }
      if (submission.kind === 'queue') continue
      next = appendUserMessage(
        next,
        submission.text,
        submission.id,
        submission.createdAt,
        submission.attachments,
      )
      if (!next.running && submission.optimisticTurn)
        next = { ...next, running: true, activeTurn: submission.optimisticTurn }
    }
    if (pending.size === 0) this.#submissions.delete(id)
    return next
  }
}

export function removePendingSubmission(
  state: ThreadState,
  submission: PendingSubmission,
): ThreadState {
  const next = removeOptimisticMessage(state, submission.id)
  return submission.optimisticTurn && next.activeTurn?.id === submission.optimisticTurn.id
    ? { ...next, running: false, activeTurn: undefined }
    : next
}

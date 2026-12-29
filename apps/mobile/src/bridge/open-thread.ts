import type {
  ApprovalDecision,
  ApprovalMode,
  Model,
  SessionDiff,
  ThreadSettings,
} from '@harness/contracts'
import { catalog, connection, projects, sessions } from '../state/app'
import { effortFor, sourceKey, type Source } from '../state/catalog'
import { listedModel } from '../state/model-names'
import { shareChoice } from '../state/last-choice'
import { sideChats } from './side-chats'
import { approvalPreview } from './approval-preview'
import { followTurn, turnAction } from './turn-undo'
import { findSession, isArchived } from '../state/projects'
import { stepsSaid } from '../../../ui/src/chat/words'
import { threadParts, type ThreadView } from '../state/thread-model'
import type { ThreadSession } from '../state/thread-session'
import { resolveModel, setupView, unlistedModel } from '../view/catalog'
import {
  approvalView,
  buildRows,
  partlyShown,
  questionsView,
  rowView,
  sameRow,
  stepItem,
  type Row,
} from '../view/thread'
import { doingNow, stepBody, fileBody, toolSteps } from '../view/steps'
import type { ApprovalSeen, ChangesView, RowView, ThreadMetaView, ThreadPatch } from '../view/types'

type Setup = Pick<ThreadSettings, 'model' | 'effort' | 'serviceTier'>

/** The model the chat's setup resolves to in its source, and the setup its next turn sends. */
type ResolvedSetup = { model: Model | undefined; setup: Setup }

/** Where chats this phone just started run, until the computer's list names them. */
export const startedSources = new Map<string, { source: string; project: string; title?: string }>()
let sourceOwner: string | undefined
export function reconcileStartedSources(owner: string | undefined, listed: readonly string[] = []) {
  if (owner !== sourceOwner) startedSources.clear()
  sourceOwner = owner
  if (startedSources.size) for (const id of listed) startedSources.delete(id)
}

/** The tier to keep when the model changes: only one the new model offers. */
function tierFor(model: Model | undefined, chosen: string | undefined): string | undefined {
  return chosen && model?.serviceTiers.some((tier) => tier.id === chosen) ? chosen : undefined
}

/**
 * A chat the screens show. Each update carries only the rows that changed, so
 * a streaming reply sends its own text and nothing else.
 */
export class OpenThread {
  readonly session: ThreadSession
  #rows = new Map<string, { row: Row; view: RowView; count: number }>()
  #order: string[] = []
  #after: string | null = null
  #stepCount = 0
  #cwd = ''
  #sent = false
  /** The chat's setup as the computer keeps it, shared with every other client. */
  #settings: ThreadSettings = {}
  #changes: ChangesView | null = null
  #wasRunning = false
  /** A move to another source, shown at once while the computer starts the chat there. */
  #moving: { source: Source; model: Model; setup: Setup } | undefined
  /** That move until it is done, so a turn or a setup change waits for it. */
  #move: Promise<void> | undefined
  #unsubscribe: Array<() => void>
  #scheduled?: ReturnType<typeof setTimeout>
  #closed = false
  #previous?: ThreadView
  #prefix = 0

  constructor(
    readonly threadId: string,
    private readonly push: (patch: ThreadPatch) => void,
    readonly opening = '',
  ) {
    this.session = sessions.acquire(threadId)
    this.#unsubscribe = [
      followTurn(threadId, () => {
        this.schedule()
        if (!turnAction(threadId, this.session.state.get().view)?.busy) void this.readChanges()
      }),
      this.session.state.subscribe(() => this.flush()),
      projects.state.subscribe(() => this.schedule()),
      catalog.state.subscribe(() => this.schedule()),
      connection.on('thread.settings', ({ threadId: changed, settings }) => {
        if (changed === this.threadId) this.#adopt(settings)
      }),
      connection.onOpen(() => void this.readSettings()),
    ]
    this.#wasRunning = this.session.state.get().view.running
    this.flush()
    void this.readSettings()
    void this.readChanges()
  }

  #settingsRevision = 0

  async readSettings(): Promise<void> {
    if (this.#closed) return
    const revision = ++this.#settingsRevision
    try {
      const settings = await connection.request('thread.settings', { threadId: this.threadId })
      if (revision === this.#settingsRevision) this.#adopt(settings)
    } catch {
      // The next reconnect reads it again; until then the chat shows its defaults.
    }
  }

  #adopt(settings: ThreadSettings): void {
    this.#settingsRevision++
    if (JSON.stringify(settings) === JSON.stringify(this.#settings)) return
    this.#settings = settings
    this.flush()
  }

  /** Changes the setup here at once and on the computer, which tells every other client. */
  async #write(setup: Setup): Promise<void> {
    await this.#settled()
    const previous = this.#settings
    const next = { ...setup, ...(previous.approval ? { approval: previous.approval } : {}) }
    this.#adopt(next)
    const revision = this.#settingsRevision
    try {
      const settings = await connection.request('thread.setSettings', {
        threadId: this.threadId,
        ...setup,
      })
      if (revision === this.#settingsRevision) this.#adopt(settings)
    } catch (error) {
      if (revision === this.#settingsRevision) this.#adopt(previous)
      throw error
    }
  }

  /** Waits for a move under way, whether or not it worked. */
  async #settled(): Promise<void> {
    await this.#move?.catch(() => undefined)
    if (this.#closed) throw Error('This chat is no longer open.')
  }

  #current(): ResolvedSetup {
    if (this.#moving) return { model: this.#moving.model, setup: this.#moving.setup }
    const source = this.source()
    const wanted = this.#settings.model
    // A model the source does not list, such as one the desktop added by hand,
    // stays the chat's model; falling back would send the next turn elsewhere.
    const model =
      (wanted && source ? listedModel(source.models, wanted) : undefined) ??
      (wanted ? unlistedModel(wanted, this.#settings.effort) : undefined) ??
      resolveModel(source, undefined, this.session.state.get().view.model)
    const effort = effortFor(model, this.#settings.effort)
    const serviceTier = tierFor(model, this.#settings.serviceTier)
    return {
      model,
      setup: {
        ...(model ? { model: model.id } : {}),
        ...(effort ? { effort } : {}),
        ...(serviceTier ? { serviceTier } : {}),
      },
    }
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    clearTimeout(this.#scheduled)
    for (const unsubscribe of this.#unsubscribe) unsubscribe()
    this.#unsubscribe = []
    sessions.release(this.threadId)
  }

  /** Coalesces list and catalog changes, which arrive in bursts, into one update. */
  schedule(): void {
    if (this.#closed || this.#scheduled !== undefined) return
    this.#scheduled = setTimeout(() => {
      this.#scheduled = undefined
      this.flush()
    }, 0)
  }

  resend(): void {
    this.#sent = false
    this.#previous = undefined
    this.#rows.clear()
    this.flush()
  }

  flush(): void {
    if (this.#closed) return
    const screen = this.session.state.get()
    const found = findSession(projects.state.get().projects, this.threadId)
    const cwd = found?.session.worktreePath ?? found?.project.path ?? ''
    if (this.#cwd !== cwd) {
      this.#rows.clear()
      this.#previous = undefined
    }
    this.#cwd = cwd
    if (this.#previous === screen.view) {
      this.push({ meta: this.meta(), rows: [], order: null, reset: false })
      return
    }
    const split = threadParts(screen.view)
    const reuse = split && this.#previous && threadParts(this.#previous)?.history === split.history
    const offset = reuse ? this.#prefix : 0
    let rows = split ? buildRows(screen.view, split.active) : buildRows(screen.view)
    if (!reuse) {
      const prefix = split ? buildRows(screen.view, split.history) : []
      this.#prefix = prefix.length
      if (prefix.length) rows = prefix.concat(rows)
    }
    this.#previous = screen.view
    const changed: RowView[] = []
    const order: string[] = []
    const seen = new Set<string>()
    this.#stepCount = 0
    this.#after = null
    let opening = true
    for (const row of rows) {
      // Like chat/rows.lineAfter, leave the first reply over the line once work follows.
      if (
        opening &&
        screen.view.running &&
        ('item' in row ? row.item.turnId : row.turnId) === screen.view.activeTurnId
      ) {
        if (row.kind === 'user') this.#after = row.key
        else if (row.kind === 'assistant') {
          if (row !== rows.at(-1)) this.#after = row.key
          opening = false
        } else if (
          row.kind !== 'notice' &&
          !(row.kind === 'steps' && row.items.every((i) => i.type === 'reasoning'))
        )
          opening = false
      }
      order.push(row.key)
      seen.add(row.key)
      let entry = this.#rows.get(row.key)
      if (!entry || !sameRow(entry.row, row)) {
        const view = rowView(
          row,
          screen.view,
          cwd,
          row.kind === 'assistant' && row.item.subagent?.check
            ? catalog.state.get().sources
            : undefined,
        )
        const count =
          view.kind === 'steps' && !view.settled
            ? view.runs.reduce(
                (n, run) =>
                  run.steps.reduce(
                    (sum, step) => sum + Number(step.icon !== 'thinking' && step.icon !== 'note'),
                    n,
                  ),
                0,
              )
            : 0
        entry = { row, view, count }
        this.#rows.set(row.key, entry)
        changed.push(view)
      }
      if (row.kind === 'steps' && row.turnId === screen.view.activeTurnId)
        this.#stepCount += entry.count
    }
    for (let i = offset; i < this.#order.length; i++) {
      const key = this.#order[i]!
      if (!seen.has(key)) this.#rows.delete(key)
    }
    const orderChanged =
      order.length + offset !== this.#order.length ||
      order.some((key, i) => this.#order[i + offset] !== key)
    if (orderChanged) this.#order = offset ? this.#order.slice(0, offset).concat(order) : order

    if (this.#wasRunning && !screen.view.running) void this.readChanges()
    this.#wasRunning = screen.view.running

    const reset = !this.#sent
    this.#sent = true
    this.push({
      meta: this.meta(),
      rows: changed,
      order: orderChanged || reset ? this.#order : null,
      reset,
    })
  }

  /** A fold in a row was opened: a long step in it is shown whole once the computer sent it. */
  async openPart(key: string, part: string): Promise<void> {
    const row = this.#rows.get(key)?.row
    const step = row && partlyShown(row, part, this.#cwd)
    if (step) await this.session.readWhole(step)
  }

  async step(key: string, part: string) {
    if (this.#closed) return null
    if (part === 'check') {
      const row = this.#rows.get(key)?.row
      if (row?.kind === 'assistant' && row.item.subagent?.check)
        await this.session.readWhole(row.item.id)
      return null
    }
    if (part.startsWith('file:')) {
      const path = part.slice(5)
      const row = this.#rows.get(key)?.row
      if (row?.kind !== 'files') return null
      for (const item of row.items) {
        if (item.shortened && toolSteps([item], this.#cwd).some((step) => step.file?.path === path))
          await this.session.readWhole(item.id)
      }
      if (this.#closed) return null
      const fresh = this.#rows.get(key)?.row
      return fresh?.kind === 'files' ? fileBody(fresh.items, path, this.#cwd) : null
    }
    if (!part.startsWith('step:')) return null
    await this.openPart(key, part)
    if (this.#closed) return null
    // The turn may have folded while the request was in flight.
    const row = this.#rows.get(key)?.row
    const id = part.slice(5)
    const item = row && stepItem(row, id, this.#cwd)
    return item ? stepBody(item, id, this.#cwd) : null
  }

  #now(view: ThreadView): ThreadMetaView['now'] {
    if (!view.running || !view.activeTurnId) return null
    const id = view.activeTurnId
    const tail = threadParts(view)?.active ?? view.items
    const items = tail.at(-1)?.turnId === id ? tail : []
    const words =
      view.approvals.length || view.userInputs.length
        ? 'Waiting for you'
        : view.doing || doingNow(items, this.#cwd)
    return {
      words,
      since: view.turnStarted[id] ?? items.at(-1)?.createdAt ?? Date.now(),
      steps: this.#stepCount,
      countText: this.#stepCount ? ' · ' + stepsSaid(this.#stepCount) : '',
      after: this.#after,
    }
  }

  source(): Source | undefined {
    if (this.#moving) return this.#moving.source
    const found = findSession(projects.state.get().projects, this.threadId)
    const sources = catalog.state.get().sources
    if (found) {
      startedSources.delete(this.threadId)
      const { session } = found
      const ref = {
        provider: session.provider,
        agent: session.agent,
        connectionId: session.connectionId,
        accountId: session.accountId,
      }
      const key = sourceKey(ref)
      const known = sources.find((entry) => entry.key === key)
      if (known) return known
      return catalog.state.get().status === 'ready' ? catalog.ensure(ref) : undefined
    }
    return sources.find((entry) => entry.key === startedSources.get(this.threadId)?.source)
  }

  meta(): ThreadMetaView {
    const screen = this.session.state.get()
    const { view } = screen
    const found = findSession(projects.state.get().projects, this.threadId)
    const source = this.source()
    const { model, setup } = this.#current()
    const rows = this.#order
    const last = rows.length > 0 ? this.#rows.get(rows[rows.length - 1]!)?.view : undefined
    const streaming = last?.kind === 'assistant' && last.streaming
    const approval = view.approvals[0]
    const question = view.userInputs[0]
    // Started here a moment ago, the chat is not in the computer's list yet.
    const started = startedSources.get(this.threadId)
    const project =
      found?.project ??
      projects.state.get().projects.find((entry) => entry.path === started?.project)
    const projectPath = project?.path ?? null
    return {
      id: this.threadId,
      title: found?.session.title.trim() || started?.title || 'New chat',
      projectName: project?.name ?? null,
      projectPath,
      pinned: found?.session.pinned ?? false,
      archived: found ? isArchived(found.session, projects.state.get().sidebar) : false,
      status: screen.status,
      // The agent's own file is gone and nothing was read from it before: some agents delete
      // chats after a few weeks. The computer's words for it are for a log.
      error: screen.error?.startsWith('Saved provider chat is unavailable')
        ? 'This chat is no longer on your computer. Some agents delete their old chats after a few weeks.'
        : (screen.error ?? null),
      running: view.running,
      turnAction: turnAction(this.threadId, view),
      now: this.#now(view),
      elsewhere: view.running && screen.elsewhere ? (source?.name ?? 'another app') : null,
      waiting: view.running && !streaming && last?.kind !== 'steps' && !approval && !question,
      hasOlder: screen.olderCursor !== undefined,
      loadingOlder: screen.loadingOlder,
      setup: setupView(
        source,
        model,
        setup,
        this.#settings.approval ?? screen.approval,
        !view.running && screen.queue.length === 0,
      ),
      approval: approval
        ? { ...approvalView(approval, projectPath), preview: approvalPreview(approval, view) }
        : null,
      questions: question ? questionsView(question) : null,
      queue: screen.queue.map((entry) => ({
        id: entry.id,
        text: entry.text.trim(),
        images: entry.attachments.length,
        paths: entry.attachments,
        held: screen.held ?? false,
        pending: screen.unconfirmed.has(entry.id),
      })),
      canSteer: screen.canSteer,
      plan: view.running ? view.plan.map((step) => ({ text: step.text, status: step.status })) : [],
      changes: this.#changes,
    }
  }

  async sendCheck(key: string) {
    const entry = this.#rows.get(key)
    const check = entry?.view.kind === 'assistant' && entry.view.check
    const report = entry?.row.kind === 'assistant' && entry.row.item.subagent?.summary?.trim()
    if (!check || !report || check.action !== 'Send to the agent' || !this.session.caughtUp)
      throw new Error('Wait for the full check before sending it.')
    if (this.session.state.get().view.running) throw new Error('Wait for the turn to finish.')
    await this.send(
      `${check.name} checked your changes and found this. Look into each point and fix the ones that hold.\n\n${report}`,
      [],
    )
  }

  async send(text: string, attachments: string[], submissionId?: string): Promise<void> {
    projects.touch(this.threadId)
    // A move under way finishes first, so the turn goes where the chat now is.
    if (this.#move) await this.#move
    await this.session.send(text, attachments, this.#current().setup, submissionId)
  }

  /**
   * Answers the request the person read. After a reconnect the panel can still show an old one,
   * and an engine may have asked something else under the same id since.
   */
  async decide(approvalId: string, seen: ApprovalSeen, decision: ApprovalDecision): Promise<void> {
    if (!this.session.caughtUp) throw new Error('Wait for the chat to catch up, then answer.')
    const asked = this.meta().approval
    const same =
      asked?.id === approvalId &&
      (asked.subject ?? null) === seen.subject &&
      (asked.path ?? null) === seen.path &&
      (asked.folder ?? null) === seen.folder &&
      (asked.reason ?? null) === seen.reason &&
      (asked.preview ?? null) === (seen.preview ?? null)
    if (!same) throw new Error('The request changed. Read the new one before you answer.')
    await this.session.respondToApproval(approvalId, decision)
  }

  async setAccess(access: ApprovalMode): Promise<void> {
    const previous = this.#settings
    this.#adopt({ ...previous, approval: access })
    const revision = this.#settingsRevision
    try {
      await this.session.setApproval(access)
    } catch (error) {
      if (revision === this.#settingsRevision) this.#adopt(previous)
      throw error
    }
    this.#share({ approval: access })
  }

  /** A pick in any chat is what the next new one starts on; a side chat's is its own. */
  #share(change: Parameters<typeof shareChoice>[0]): void {
    if (!sideChats.has(this.threadId)) shareChoice(change)
  }

  async setEffort(effort: string): Promise<void> {
    await this.#write({ ...this.#current().setup, effort })
    this.#share({ effort })
  }

  /** A provider's faster routing, such as Codex's Fast tier; absent is the standard one. */
  async setTier(tier: string | null): Promise<void> {
    const { serviceTier: _previous, ...rest } = this.#current().setup
    await this.#write(tier ? { ...rest, serviceTier: tier } : rest)
    this.#share({ serviceTier: tier })
  }

  /**
   * Picks a model; one from another source moves the chat there, once its turn
   * is done. The pick shows at once: starting the chat on the other source
   * takes the computer a few seconds, and a failed move puts the old one back.
   */
  async setModel(key: string, modelId: string): Promise<void> {
    await this.#settled()
    const current = this.source()
    const target = catalog.state.get().sources.find((entry) => entry.key === key)
    const picked = target?.models.find((model) => model.id === modelId)
    if (!target || !picked) throw new Error('That model is no longer offered.')
    if (target.key === current?.key) {
      const { setup } = this.#current()
      const effort = effortFor(picked, setup.effort)
      const serviceTier = tierFor(picked, setup.serviceTier)
      await this.#write({
        model: picked.id,
        ...(effort ? { effort } : {}),
        ...(serviceTier ? { serviceTier } : {}),
      })
      this.#share({ source: target, model: picked.id, serviceTier: serviceTier ?? null })
      return
    }
    const screen = this.session.state.get()
    if (screen.view.running || screen.queue.length > 0) {
      throw new Error('A chat can move to another provider once its turn has finished.')
    }
    const effort = effortFor(picked, undefined)
    const approval = this.#settings.approval ?? screen.approval
    this.#moving = {
      source: target,
      model: picked,
      setup: { model: picked.id, ...(effort ? { effort } : {}) },
    }
    this.flush()
    const move = this.#moveTo(target, picked, effort, approval)
    this.#move = move
    try {
      await move
      this.#share({ source: target, model: picked.id })
    } finally {
      if (this.#move === move) this.#move = undefined
    }
  }

  async #moveTo(
    target: Source,
    picked: Model,
    effort: string | undefined,
    approval: ApprovalMode,
  ): Promise<void> {
    try {
      await connection.request('thread.changeProvider', {
        threadId: this.threadId,
        provider: target.provider,
        ...(target.agent ? { agent: target.agent } : {}),
        ...(target.accountId ? { accountId: target.accountId } : {}),
        model: picked.id,
        ...(effort ? { effort } : {}),
        approval,
      })
    } catch (error) {
      this.#moving = undefined
      this.flush()
      // Whether a dropped link moved the chat is unknown: the list asks the computer again.
      void projects.refresh().catch(() => undefined)
      throw error
    }
    try {
      await Promise.all([projects.refresh(), this.readSettings()])
    } finally {
      // The list and the settings now say where the chat is.
      this.#moving = undefined
      this.flush()
    }
  }

  async diff(): Promise<SessionDiff> {
    const found = findSession(projects.state.get().projects, this.threadId)
    if (!found) throw new Error('This chat is not on the computer’s list yet.')
    const diff = await connection.request('workspace.diff', {
      projectPath: found.project.path,
      threadId: this.threadId,
    })
    this.#adoptChanges(diff)
    return diff
  }

  /** The chat's uncommitted changes in numbers, for the title bar. */
  async readChanges(): Promise<void> {
    if (!findSession(projects.state.get().projects, this.threadId)) return
    try {
      await this.diff()
    } catch {
      // A folder without git has nothing to review; the button stays away.
    }
  }

  #adoptChanges(diff: SessionDiff): void {
    let added = 0
    let removed = 0
    for (const file of diff.files) {
      for (const hunk of file.hunks) {
        for (const line of hunk.lines) {
          if (line.kind === 'addition') added += 1
          else if (line.kind === 'deletion') removed += 1
        }
      }
    }
    const next = diff.files.length > 0 ? { files: diff.files.length, added, removed } : null
    if (JSON.stringify(next) === JSON.stringify(this.#changes)) return
    this.#changes = next
    this.flush()
  }
}

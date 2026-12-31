/**
 * A chat's helpers (the sub-agents its agent starts), answered from TasteCode's server:
 * `chat.helpers` (the list, kept current while the window watches it) and `chat.helper` (one
 * helper's conversation, shown as a chat under an id the window names, `as`). That
 * conversation's `chat.answer` and `chat.stop` come here too.
 *
 * - The list is what the chat's rows say (heard from what the chat half tells the window, so
 *   the chat isn't read twice), with what the server lists of the helpers TasteCode started
 *   itself (`thread.subagents`: those on pages of the chat that aren't read yet too, and the
 *   chat each runs in) and their calls' snapshots as they come (`thread.event`).
 * - A helper TasteCode started runs in a hidden chat of its own: read with `thread.history`,
 *   followed on `subagent.event` (never on `thread.event`), its asks answered and its turn
 *   stopped there. One that waits because a helper of its own asks says which, and that one's
 *   chat is opened the same way. An agent's own helper may have a saved copy
 *   (`thread.subagentTranscript`,
 *   when the agent can say so), read again every few seconds while it runs and is open.
 *
 * Streamed text: `thread.event` deltas are dropped on the first comparison; a helper's own
 * `subagent.event` deltas go into its conversation's mirror, one append each, as a chat's do.
 */
import type {
  ChatHelper,
  ChatSetup,
  ClientMessage,
  HelpersClientMessage,
  HostMessage,
} from '@yolren/contracts'
import { sameModel } from '../../listed-as'
import { givenLabel } from '../agents/words'
import type { Subagent } from '../core/dev'
import { DEFAULT_ACCOUNT, type Roster } from '../core/roster'
import { sourceId } from '../core/sources'
import type { Connection, Emit, Kept, ProjectsStore, RosterStore } from '../core/types'
import { HelperRows, helperList, helperOf, savedEvents } from '../chat/helpers'
import { clip } from '../chat/items'
import { createLocal } from '../chat/local'
import { blankInfo, ChatMirror, type Entry } from '../chat/mirror'
import { answerWait } from '../chat/questions'
import { FLUSH_MS, picks } from '../chat/service'
import { NO_REASON, notAnswered, notRead, notStopped, SECRET_ANSWER } from '../chat/words'
import { talkId } from '../../features/subagents/talk'
import { helperNotStopped, omitted, STILL_RUNS } from './words'

/** A saved conversation is read again this often while its helper runs and it's open. */
export const SAVED_POLL_MS = 5_000
/** A helper whose Stop was taken has this long to end; then it can be stopped again (ms). */
export const STOP_WAIT_MS = 20_000

const SETUP: ChatSetup = { agent: '', model: '', effort: '', mode: 'ask' }

const why = (error: unknown) =>
  (error instanceof Error ? error.message : typeof error === 'string' ? error : '') || NO_REASON

/** A helper TasteCode started, or any call's snapshot heard since the list was watched. */
type Run = { at: number; subagent: Subagent; done: boolean }

/** A chat whose helpers the window watches. */
type Watch = {
  ui: string
  thread: string | undefined
  runs: Map<string, Run>
  /** The server's list was read, or couldn't be: an empty list then says there are none. */
  read: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  /** The list as last told, to tell only a change. */
  last: string
  list: ChatHelper[]
  /** Helpers Stop was pressed for: true until they end, then gone; else why it did nothing. */
  stops: Map<string, true | string>
}

/** A helper's conversation the window has open. */
type Talk = {
  as: string
  chat: string
  item: string
  kind: 'live' | 'saved' | 'none'
  /** The parent chat's server id. */
  thread: string | undefined
  /** `saved`: the agent of a workflow it is of; none: the helper's own. */
  agent: string | undefined
  /** `live`: the helper's own chat, or that of the one below it that asks. */
  child: string | undefined
  cwd: string
  mirror: ChatMirror
  loading: boolean
  buffer: Entry[]
  sent: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  poll: ReturnType<typeof setTimeout> | undefined
  /** `saved`: its helper still runs, so it's read again. */
  running: boolean
  reading: boolean
  /** Asked to read while a read was under way: once more after it. */
  again: boolean
  closed: boolean
}

export function createHelpersService(deps: {
  connection: Connection
  projects: ProjectsStore
  roster: RosterStore
  emit: Emit
  kept: Kept
}): {
  handles(message: ClientMessage): boolean
  handle(message: ClientMessage): void
  /** What the chat half told the window: the chats' rows, for their helpers. */
  heard(message: HostMessage): void
} {
  const { connection, projects, roster, emit } = deps
  const local = createLocal(deps.kept)
  const request = connection.request

  /** Each chat's helpers as its rows say, by the window's id. Only chats that have some. */
  const rowsOf = new Map<string, HelperRows>()
  /** By the window's id, and by the server's. */
  const watches = new Map<string, Watch>()
  const watchOf = new Map<string, Watch>()
  /** By `as`, and live ones by the helper's own chat. */
  const talks = new Map<string, Talk>()
  const talkOf = new Map<string, Talk>()
  /** Every `as` ever opened: what's told of one is never taken for a chat's rows. */
  const ours = new Set<string>()

  /** The server's id for a chat the window names (one it made has another). */
  function threadOf(ui: string): string | undefined {
    if (projects.session(ui)) return ui
    local.reload()
    return local.aliased(ui)
  }

  /* ---------- The list ---------- */

  /** The name of the account a helper runs as (the one it was given, else its address): on its
      chat's own agent only when that isn't the chat's account, on another agent whenever that
      agent has several. An ACP agent or a harness signs in by itself, so it has none. */
  function accountOf(agent: Subagent, watch: Watch): string | undefined {
    if (!agent.provider || agent.agent !== undefined) return undefined
    const accounts = (roster as Partial<Roster>).accounts?.(agent.provider) ?? []
    const runs = agent.accountId ?? DEFAULT_ACCOUNT
    const chat = watch.thread ? projects.session(watch.thread)?.session : undefined
    if (chat && chat.agent === undefined && chat.provider === agent.provider) {
      if (runs === (chat.accountId ?? DEFAULT_ACCOUNT)) return undefined
    } else if (accounts.length < 2) return undefined
    const account = accounts.find((one) => one.id === runs)
    // "Default" and "Account 2" would say nothing of which one it is.
    return account ? (givenLabel(account.id, account.label) ?? account.email) : undefined
  }

  function listed(item: string, run: Run): ChatHelper {
    const { subagent } = run
    const report = clip(subagent.summary).output
    return {
      ...helperOf({ id: item, createdAt: run.at }, subagent),
      ...(report ? { report } : {}),
      ...(subagent.threadId ? { transcript: 'live' as const } : {}),
    }
  }

  function tell(watch: Watch) {
    clearTimeout(watch.timer)
    watch.timer = undefined
    // Not watched any more (or watched anew, by another).
    if (watches.get(watch.ui) !== watch) return
    const chat = watch.thread ? projects.session(watch.thread)?.session : undefined
    const home = chat && sourceId(chat)
    const helpers = helperList(
      rowsOf.get(watch.ui)?.values() ?? [],
      [...watch.runs].map(([item, run]) => listed(item, run)),
      (helper) => {
        // A native subagent can use a different model from its chat. Never guess from the
        // chat's selection, which can also change after this particular run has finished.
        const id = helper.source ?? home
        const source = id ? roster.source(id) : undefined
        const agent = watch.runs.get(helper.item)?.subagent
        const name = source?.name ?? agent?.agent ?? id ?? 'Unknown provider'
        // An agent says the full id of a model it lists by a short one ("sonnet").
        const models = (source?.models ?? []).map((m) => ({ id: m.id, name: m.displayName }))
        const nameOf = (model: string) => sameModel(models, model)?.name ?? model
        const model =
          (helper.model && nameOf(helper.model)) ||
          (helper.source ? 'Provider default' : 'Model not reported')
        const account = agent && accountOf(agent, watch)
        const on = [name, model, account].filter(Boolean).join(' · ')
        const reads = !helper.source && source?.capabilities?.subagentTranscript
        const saved = reads && !helper.transcript && !helper.workflow
        const runs = helper.state === 'running'
        if (!runs) watch.stops.delete(helper.item)
        const stop = watch.stops.get(helper.item)
        return {
          ...helper,
          // Its logo comes with the roster: one that isn't there would show nothing.
          ...(source ? { agent: source.id } : {}),
          on,
          ...(helper.model ? { modelName: model } : {}),
          ...(helper.workflow?.agents
            ? {
                workflow: {
                  ...helper.workflow,
                  agents: helper.workflow.agents.map(({ transcript, ...one }) => ({
                    ...one,
                    ...(one.model ? { modelName: nameOf(one.model) } : {}),
                    ...(reads && transcript ? { transcript } : {}),
                  })),
                },
              }
            : {}),
          ...(saved ? { transcript: 'saved' as const } : {}),
          ...(runs && stopOf(watch, helper) ? { stops: true as const } : {}),
          ...(stop === true ? { stopping: true as const } : stop ? { problem: stop } : {}),
        }
      },
    )
    watch.list = helpers
    followSaved(watch)
    if (helpers.length === 0 && !watch.read) return
    const said = JSON.stringify(helpers)
    if (said === watch.last) return
    watch.last = said
    emit({ type: 'chat.helpers', chat: watch.ui, helpers })
  }

  const later = (watch: Watch) => {
    watch.timer ??= setTimeout(() => tell(watch), FLUSH_MS)
  }

  /**
   * How one helper is stopped while its chat goes on, or nothing where it can't be: one
   * TasteCode started by its own chat's turn, an agent's own where that agent can end one.
   */
  function stopOf(watch: Watch, helper: ChatHelper): (() => Promise<unknown>) | undefined {
    const { item, source: elsewhere } = helper
    const child = watch.runs.get(item)?.subagent.threadId
    if (child) return () => request('thread.interrupt', { threadId: child })
    const threadId = watch.thread
    const chat = threadId ? projects.session(threadId)?.session : undefined
    const source = chat && roster.source(sourceId(chat))
    if (!threadId || elsewhere || !source?.capabilities?.subagentStop) return undefined
    return () => request('thread.stopSubagent', { threadId, itemId: item })
  }

  /** Stops helpers from the list: each says it is stopping until it has, or why it wasn't. */
  function stopThese(ui: string, items: readonly string[]) {
    const watch = watches.get(ui)
    if (!watch) return
    for (const item of items) {
      const helper = watch.list.find((one) => one.item === item)
      if (helper?.state !== 'running' || watch.stops.get(item) === true) continue
      const stop = stopOf(watch, helper)
      if (!stop) continue
      watch.stops.set(item, true)
      // Its conversation, where it is open, ends at the press too, as a chat's does.
      const talk = talks.get(talkId(ui, item))
      if (talk?.kind === 'live' && talk.mirror.cutTurn()) flush(talk)
      const overdue = () => {
        // Its end is told by itself. One that never tells it must not be "Stopping…" for good.
        if (watch.stops.get(item) !== true) return
        watch.stops.set(item, helperNotStopped(STILL_RUNS))
        later(watch)
      }
      const taken = () => void setTimeout(overdue, STOP_WAIT_MS)
      stop().then(taken, async (error: unknown) => {
        if (watch.stops.get(item) === true) watch.stops.set(item, helperNotStopped(why(error)))
        later(watch)
        if (talk?.kind !== 'live' || talk.closed) return
        talk.mirror.cutOver()
        await readLive(talk)
      })
    }
    tell(watch)
  }

  async function readListed(watch: Watch) {
    const threadId = watch.thread
    if (!threadId) return
    try {
      const { subagents } = await request('thread.subagents', { threadId })
      for (const one of subagents) {
        const had = watch.runs.get(one.itemId)
        // What the call said since is newer than the list.
        if (had?.done) continue
        watch.runs.set(one.itemId, { at: one.createdAt, subagent: one.subagent, done: false })
      }
    } catch {
      // A server without the list: the rows still show.
    }
    watch.read = true
    later(watch)
  }

  /** Reads a watched chat's list once the server's id for it is known. */
  function findThread(watch: Watch) {
    if (watch.thread) return
    watch.thread = threadOf(watch.ui)
    if (watch.thread) {
      watchOf.set(watch.thread, watch)
      void readListed(watch)
    } else if (projects.known && !watch.read) {
      // A chat the server doesn't have yet has no list there.
      watch.read = true
      later(watch)
    }
  }
  // The tool can be up before the projects are, as when the app starts with it open.
  projects.subscribe(() => {
    for (const watch of watches.values()) findThread(watch)
  })
  // Models can arrive after history. Only refresh panels someone is looking at.
  roster.subscribe(() => {
    for (const watch of watches.values()) later(watch)
  })

  function watch(ui: string, on: boolean) {
    const had = watches.get(ui)
    if (!on) {
      if (!had) return
      clearTimeout(had.timer)
      watches.delete(ui)
      if (had.thread) watchOf.delete(had.thread)
      return
    }
    if (had) {
      had.last = ''
      return tell(had)
    }
    const fresh: Watch = {
      ui,
      thread: undefined,
      runs: new Map(),
      read: false,
      timer: undefined,
      last: '',
      list: [],
      stops: new Map(),
    }
    watches.set(ui, fresh)
    findThread(fresh)
    tell(fresh)
  }

  connection.on('thread.event', ({ threadId, event }) => {
    // Streamed text, hundreds of pieces a second, goes no further than this.
    if (event.type !== 'item.started' && event.type !== 'item.completed') return
    const agent = event.item.subagent
    if (!agent) return
    const watch = watchOf.get(threadId)
    if (!watch) return
    const done = event.type === 'item.completed'
    const had = watch.runs.get(event.item.id)
    // Finished is finished: a start heard again after it changes nothing.
    if (had?.done && !done) return
    watch.runs.set(event.item.id, { at: event.item.createdAt, subagent: agent, done })
    later(watch)
  })

  function heard(message: HostMessage) {
    if (message.type !== 'chat.history' && message.type !== 'chat.events') return
    // A helper's conversation of ours, not a chat of the chat half's.
    if (ours.has(message.chat)) return
    let rows = rowsOf.get(message.chat)
    let changed: boolean
    if (message.type === 'chat.history') {
      rows ??= new HelperRows()
      changed = rows.whole(message.items)
    } else {
      const any = message.events.some(
        (event) => 'item' in event && event.item.kind === 'tool' && event.item.helper,
      )
      if (!rows && !any) return
      rows ??= new HelperRows()
      changed = rows.events(message.events)
    }
    if (rows.size > 0) rowsOf.set(message.chat, rows)
    else rowsOf.delete(message.chat)
    const watched = watches.get(message.chat)
    if (!changed || !watched) return
    // A chat made here gets its server id a moment after it's shown.
    findThread(watched)
    later(watched)
  }

  /* ---------- A helper's conversation ---------- */

  function sendHistory(talk: Talk) {
    clearTimeout(talk.timer)
    talk.timer = undefined
    talk.mirror.drain()
    talk.sent = true
    emit({ type: 'chat.history', chat: talk.as, ...talk.mirror.history() })
  }

  /** Nothing to read: the window shows what the list says of it. */
  function sendMissing(talk: Talk) {
    talk.sent = true
    emit({ type: 'chat.history', chat: talk.as, items: [], info: blankInfo(SETUP), missing: true })
  }

  function flush(talk: Talk) {
    clearTimeout(talk.timer)
    talk.timer = undefined
    if (!talk.sent || talk.loading || talk.closed) return
    const { events, reset } = talk.mirror.drain()
    if (reset) sendHistory(talk)
    else if (events.length > 0) emit({ type: 'chat.events', chat: talk.as, events })
    // As in a chat (chat/service.ts): the rest of a think follows, also when it falls silent.
    if (talk.mirror.pending) schedule(talk)
  }

  const schedule = (talk: Talk) => {
    talk.timer ??= setTimeout(() => flush(talk), FLUSH_MS)
  }

  const note = (talk: Talk, text: string) => {
    talk.mirror.note(`note:${crypto.randomUUID()}`, text)
    schedule(talk)
  }

  async function readLive(talk: Talk) {
    const threadId = talk.child
    if (!threadId || talk.loading) return
    talk.loading = true
    try {
      const history = await request('thread.history', { threadId })
      if (talk.closed) return
      const mirror = new ChatMirror({ cwd: talk.cwd, setup: SETUP })
      mirror.replay(history.events)
      // What happened while it was read: only what's after it counts.
      mirror.replay(talk.buffer)
      talk.buffer = []
      if (!history.running && mirror.running) mirror.stopped()
      talk.mirror = mirror
      talk.loading = false
      sendHistory(talk)
    } catch (error) {
      talk.loading = false
      talk.buffer = []
      if (talk.closed || connection.state !== 'open') return
      talk.mirror.note('note:load', notRead(why(error)))
      sendHistory(talk)
    }
  }

  const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

  function pollLater(talk: Talk) {
    clearTimeout(talk.poll)
    talk.poll = undefined
    if (talk.closed || !talk.running) return
    talk.poll = setTimeout(() => {
      talk.poll = undefined
      // A hidden window doesn't read; it asks again a little later.
      if (visible()) void readSaved(talk)
      else pollLater(talk)
    }, SAVED_POLL_MS)
  }

  async function readSaved(talk: Talk) {
    const threadId = talk.thread
    if (!threadId) return
    if (talk.reading) {
      talk.again = true
      return
    }
    talk.reading = true
    try {
      const reply = await request('thread.subagentTranscript', {
        threadId,
        itemId: talk.item,
        ...(talk.agent === undefined ? {} : { agentId: talk.agent }),
      })
      if (talk.closed) return
      if (reply.items.length === 0) return sendMissing(talk)
      const mirror = new ChatMirror({ cwd: talk.cwd, setup: SETUP })
      mirror.replay(savedEvents(reply.items))
      const left = reply.omitted ?? 0
      if (left > 0)
        mirror.prepend([{ id: 'note:omitted', kind: 'notice', text: omitted(left) }], {
          turns: 0,
          worked: 0,
          files: [],
        })
      talk.mirror = mirror
      sendHistory(talk)
    } catch (error) {
      if (talk.closed) return
      talk.mirror = new ChatMirror({ cwd: talk.cwd, setup: SETUP })
      talk.mirror.note('note:load', notRead(why(error)))
      sendHistory(talk)
    } finally {
      talk.reading = false
      if (talk.again && !talk.closed) {
        talk.again = false
        void readSaved(talk)
      } else pollLater(talk)
    }
  }

  /** A saved conversation whose helper has finished is read once more, for its end. */
  function followSaved(watch: Watch) {
    for (const talk of talks.values()) {
      if (talk.chat !== watch.ui || talk.kind !== 'saved' || !talk.running) continue
      const helper = watch.list.find((one) => one.item === talk.item)
      if (!helper || isAtWork(helper, talk.agent)) continue
      talk.running = false
      void readSaved(talk)
    }
  }

  /** One agent of a workflow is over before that is. */
  const isAtWork = (helper: ChatHelper | undefined, agent: string | undefined) =>
    helper?.state === 'running' &&
    (agent === undefined ||
      helper.workflow?.agents?.find((one) => one.transcript === agent)?.state === 'running')

  function close(as: string) {
    const talk = talks.get(as)
    if (!talk) return
    talk.closed = true
    clearTimeout(talk.timer)
    clearTimeout(talk.poll)
    talks.delete(as)
    if (talk.child) talkOf.delete(talk.child)
  }

  function open(message: Extract<HelpersClientMessage, { type: 'chat.helper' }>) {
    const { chat, item, as, agent } = message
    if (!message.open) return close(as)
    const watch = watches.get(chat)
    const thread = watch?.thread ?? threadOf(chat)
    const run = watch?.runs.get(item)
    const helper = watch?.list.find((one) => one.item === item)
    const child = message.asks ? run?.subagent.askingThreadId : run?.subagent.threadId
    const saved =
      agent === undefined
        ? !message.asks && helper?.transcript === 'saved'
        : helper?.workflow?.agents?.some((one) => one.transcript === agent)
    const kind = child ? 'live' : saved ? 'saved' : 'none'
    const had = talks.get(as)
    // Open already, the same way: the window gets it whole again.
    if (had && had.kind === kind && had.child === child) {
      if (had.sent && !had.loading) sendHistory(had)
      return
    }
    if (had) close(as)
    const entry = thread ? projects.session(thread) : undefined
    const talk: Talk = {
      as,
      chat,
      item,
      kind,
      thread,
      agent,
      child,
      cwd: entry && !entry.project.chat ? entry.project.path : '',
      mirror: new ChatMirror({ cwd: '', setup: SETUP }),
      loading: false,
      buffer: [],
      sent: false,
      timer: undefined,
      poll: undefined,
      running: isAtWork(helper, agent),
      reading: false,
      again: false,
      closed: false,
    }
    talks.set(as, talk)
    ours.add(as)
    if (kind === 'live' && child) {
      talkOf.set(child, talk)
      void readLive(talk)
    } else if (kind === 'saved' && thread) void readSaved(talk)
    else sendMissing(talk)
  }

  connection.on('subagent.event', ({ threadId, event, seq }) => {
    const talk = talkOf.get(threadId)
    if (!talk) return
    if (talk.loading) talk.buffer.push({ seq, event })
    else {
      talk.mirror.apply(event, seq)
      schedule(talk)
    }
  })

  connection.onResync(() => {
    // Pushes were missed: what's kept from them is read again, and the list is the newer word
    // on every helper that isn't heard of meanwhile.
    for (const watch of watches.values()) {
      for (const run of watch.runs.values()) run.done = false
      void readListed(watch)
    }
    for (const talk of talks.values()) {
      if (talk.kind === 'live') void readLive(talk)
      else if (talk.kind === 'saved') void readSaved(talk)
    }
  })

  function stop(talk: Talk) {
    const threadId = talk.child
    if (talk.kind !== 'live' || !threadId) return
    // It ends in the window from the press on, as a chat does (`cut` in chat/service.ts).
    if (talk.mirror.cutTurn()) flush(talk)
    request('thread.interrupt', { threadId }).catch(async (error: unknown) => {
      if (talk.closed) return
      // Not stopped after all: it is shown again as it stands.
      talk.mirror.cutOver()
      await readLive(talk)
      if (!talk.closed) note(talk, notStopped(why(error)))
    })
  }

  function answer(talk: Talk, message: Extract<ClientMessage, { type: 'chat.answer' }>) {
    const threadId = talk.child
    if (talk.kind !== 'live' || !threadId) return
    const row = String(message.item)
    const allow = message.allow === true
    const approvalId = talk.mirror.approvalOf(row)
    if (approvalId !== undefined) {
      talk.mirror.settleApproval(row, allow)
      schedule(talk)
      request('thread.respondToApproval', {
        threadId,
        approvalId,
        decision: !allow ? 'deny' : message.always === true ? 'approve-session' : 'approve',
      })
        .then((result) => {
          if (result?.alreadyAnswered) return readLive(talk)
        })
        .catch((error: unknown) => {
          // Not answered after all: it asks again.
          talk.mirror.settleApproval(row, null)
          note(talk, notAnswered(why(error)))
        })
      return
    }
    const asked = talk.mirror.questionOf(row)
    if (!asked) return
    const picked = allow && message.answers ? message.answers : {}
    const answers: Record<string, string[]> = {}
    // As the chat half answers: what the answered question shows, a hidden one hidden.
    const shown: Record<string, string> = {}
    for (const question of asked.questions) {
      const said = picked[question.question]
      if (typeof said !== 'string' || !said.trim()) continue
      const text = said.trim().slice(0, 2000)
      // One choice is one answer, whatever its words; only a multiple choice was joined.
      answers[question.id] =
        question.multiSelect === true
          ? picks(
              text,
              question.options?.map((one) => one.label),
            )
          : [text]
      shown[question.question] = question.secret ? SECRET_ANSWER : text
    }
    // Skipped: no answers at all, as the chat half sends it.
    const skipped = Object.keys(answers).length === 0
    talk.mirror.settleQuestion(row, skipped ? null : shown)
    schedule(talk)
    request('thread.respondToUserInput', { threadId, requestId: asked.id, answers })
      .then((result) => {
        if (result?.alreadyAnswered) return readLive(talk)
      })
      .catch((error: unknown) => {
        talk.mirror.settleQuestion(row, undefined)
        note(talk, notAnswered(why(error)))
      })
  }

  return {
    handles(message) {
      if (
        message.type === 'chat.helpers' ||
        message.type === 'chat.helper' ||
        message.type === 'chat.helperStop'
      )
        return true
      if (
        message.type === 'chat.answer' ||
        message.type === 'chat.questionWait' ||
        message.type === 'chat.stop'
      )
        return talks.has(message.chat)
      return false
    },
    handle(message) {
      switch (message.type) {
        case 'chat.helpers':
          return watch(message.chat, message.watch === true)
        case 'chat.helper':
          return open(message)
        case 'chat.helperStop':
          return stopThese(message.chat, message.items)
        case 'chat.answer': {
          const talk = talks.get(message.chat)
          return talk ? answer(talk, message) : undefined
        }
        case 'chat.questionWait': {
          const talk = talks.get(message.chat)
          const asked = talk?.mirror.questionOf(String(message.item))
          return void answerWait({ request, emit }, message, talk?.child, asked?.id)
        }
        case 'chat.stop': {
          const talk = talks.get(message.chat)
          return talk ? stop(talk) : undefined
        }
      }
    },
    heard,
  }
}

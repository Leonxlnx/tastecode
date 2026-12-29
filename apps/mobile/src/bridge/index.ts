import { sourceKey } from '../state/catalog'
import { TasteLink } from '../../modules/tastecode-link'
import { TasteUI, type ActionEvent } from '../../modules/tastecode-ui'
import { IndeterminateError, linkIssue } from '../link/errors'
import { cancelPairing, readComputers } from '../link/pairing'
import {
  catalog,
  connection,
  forgetComputer,
  pairing,
  pairWith,
  projects,
  switchComputer,
} from '../state/app'
import { UnconfirmedPrompt, checkSaved } from '../state/delivery'
import { SessionSearch } from '../state/search'
import { Commands } from '../state/commands'
import { message } from '../state/thread-session'
import { catalogView } from '../view/catalog'
import { chatsView } from '../view/chats'
import type { Action, LinkView } from '../view/types'
import { NewChat } from './new-chat'
import { forgetNewChatChoice } from '../state/new-chat'
import { alertChanges } from './alerts'
import { OpenThread, reconcileStartedSources } from './open-thread'
import { areaAction, startAreas, type AreaAction } from './areas'

/** Groups of four, so two people can read a key aloud and compare it. */
function fingerprint(key: string): string {
  return (key.slice(0, 16).match(/.{1,4}/g) ?? []).join(' ')
}

function phoneFingerprint(): string {
  try {
    return fingerprint(TasteLink.deviceKey())
  } catch {
    // A locked Keychain must leave Settings usable. Connecting still requires the key.
    return 'Unavailable'
  }
}

function linkView(): LinkView {
  const status = connection.status.get()
  const current = pairing.get()
  const phoneKey = phoneFingerprint()
  const saved = readComputers()
  // An unavailable Keychain must never be treated as an instruction to erase offline work.
  const readable =
    saved &&
    phoneKey !== 'Unavailable' &&
    (!current || !!current.secret || saved.some((item) => item.key === current.key))
  return {
    ...(readable
      ? { computers: saved.map(({ key, name, label }) => ({ key, name: label ?? name })) }
      : {}),
    since: status.phase === 'open' ? status.since : null,
    quality: status.phase === 'open' ? (status.quality ?? null) : null,
    path: status.phase === 'open' ? (status.path ?? null) : null,
    paired: current !== undefined && current.secret === undefined,
    pairing: current?.secret !== undefined,
    computerName: current?.label ?? current?.name ?? null,
    defaultName: current?.name ?? null,
    phase: status.phase,
    host: status.phase === 'open' ? status.host : null,
    hosts: current?.hosts ?? [],
    port: current?.port ?? null,
    issue: status.phase === 'waiting' || status.phase === 'refused' ? linkIssue(status.code) : null,
    error: status.phase === 'waiting' || status.phase === 'refused' ? status.error : null,
    retryAt: status.phase === 'waiting' ? status.retryAt : null,
    computerKey: current ? fingerprint(current.key) : null,
    revoked: status.phase === 'refused' && status.code === 'not_paired',
    cacheOwner: current?.key ?? null,
    phoneKey,
  }
}

const sent = new Map<string, string>()

/** Sends a piece of state unless the screens already have exactly that. */
function update(key: string, value: unknown): void {
  const json = JSON.stringify(value)
  if (sent.get(key) === json) return
  sent.set(key, json)
  TasteUI.update(key, json)
}

const threads = new Map<string, OpenThread>()

function openThread(threadId: string, opening: string): OpenThread {
  const existing = threads.get(threadId)
  if (existing?.opening === opening) return existing
  existing?.close()
  const thread = new OpenThread(
    threadId,
    (patch) => TasteUI.update(`thread:${threadId}`, JSON.stringify({ ...patch, opening })),
    opening,
  )
  threads.set(threadId, thread)
  return thread
}

function thread(threadId: string): OpenThread {
  const open = threads.get(threadId)
  if (!open) throw new Error('This chat is not open.')
  return open
}

const search = new SessionSearch(connection)

let commands: Commands
let newChat: NewChat | undefined
let refreshingAlerts = false

async function perform(action: Action): Promise<unknown> {
  if ('owner' in action && action.owner !== undefined && action.owner !== connection.pairing?.key)
    throw Error('This draft belongs to another computer.')
  const inArea = areaAction(action.type)
  if (inArea) return inArea(action as AreaAction)
  // A disconnect can reach the link before the native controls are disabled.
  if (
    action.type === 'thread.send' ||
    action.type === 'thread.sendCheck' ||
    action.type === 'thread.stop' ||
    action.type === 'thread.decide' ||
    action.type === 'thread.answer'
  ) {
    if (
      connection.status.get().phase !== 'open' ||
      thread(action.threadId).session.state.get().status !== 'ready'
    ) {
      throw new Error('Wait for the chat to reconnect.')
    }
  }
  switch (action.type) {
    case 'alerts.pause':
      refreshingAlerts = false
      if (pairing.get() && !pairing.get()?.secret && connection.status.get().phase !== 'refused')
        connection.stop()
      return null
    case 'alerts.resume':
    case 'alerts.refresh': {
      const current = pairing.get()
      if (!current || current.secret || connection.status.get().phase === 'refused') return false
      refreshingAlerts = action.type === 'alerts.refresh'
      if (connection.status.get().phase === 'idle') connection.start(current)
      if (action.type === 'alerts.resume') return true
      await projects.refresh()
      return projects.state.get().status === 'ready' && !projects.state.get().error
    }
    case 'search':
      return search.page(action.query, action.projectPath, action.more)
    case 'pair':
      pairWith(action.link, action.confirmed === true, action.name)
      return null
    case 'computer.switch':
      switchComputer(action.key)
      return null
    case 'pair.cancel':
      cancelPairing(pairing, connection)
      return null
    case 'forget':
      if (!action.owner || pairing.get()?.key !== action.owner)
        throw Error('Confirm the computer in Devices.')
      return forgetComputer().then((removed) => {
        if (action.owner && readComputers()?.some((c) => c.key === action.owner) === false)
          forgetNewChatChoice(action.owner)
        return removed
      })
    case 'reconnect':
      connection.reconnectNow()
      return null
    case 'computer.rename':
      connection.relabel(action.name.trim() || undefined)
      return null
    case 'refresh':
      await projects.refresh()
      return null
    case 'thread.open':
      openThread(action.threadId, action.opening)
      return null
    case 'thread.resend':
      if (threads.get(action.threadId)?.opening === action.opening)
        threads.get(action.threadId)?.resend()
      return null
    case 'thread.close':
      if (threads.get(action.threadId)?.opening !== action.opening) return null
      threads.get(action.threadId)?.close()
      threads.delete(action.threadId)
      return null
    case 'thread.loadOlder':
      await thread(action.threadId).session.loadOlder()
      return null
    case 'thread.step':
      return threads.get(action.threadId)?.step(action.row, action.part) ?? null
    case 'thread.send':
      await thread(action.threadId).send(action.text, action.attachments, action.submissionId)
      return null
    case 'thread.sendCheck':
      await thread(action.threadId).sendCheck(action.row)
      return null
    case 'thread.stop':
      if (action.requestId && thread(action.threadId).meta().questions?.id !== action.requestId)
        throw Error('This question is no longer waiting for an answer.')
      await thread(action.threadId).session.interrupt()
      return null
    case 'thread.decide':
      await thread(action.threadId).decide(action.approvalId, action.seen, action.decision)
      return null
    case 'thread.answer':
      await thread(action.threadId).session.respondToUserInput(action.requestId, action.answers)
      return null
    case 'thread.steer':
      await thread(action.threadId).session.steer(action.queuedId)
      return null
    case 'thread.unqueue':
      await thread(action.threadId).session.deleteQueued(action.queuedId)
      return null
    case 'thread.setAccess':
      await thread(action.threadId).setAccess(action.access)
      return null
    case 'thread.setModel':
      await thread(action.threadId).setModel(action.sourceKey, action.model)
      return null
    case 'thread.setEffort':
      await thread(action.threadId).setEffort(action.effort)
      return null
    case 'thread.setTier':
      await thread(action.threadId).setTier(action.tier)
      return null
    case 'thread.reorderQueued':
      await thread(action.threadId).session.reorderQueued(action.queuedId, action.index)
      return null
    case 'thread.editQueued':
      return thread(action.threadId).session.takeQueued(action.queuedId)
    case 'thread.pin':
      await projects.pinChat(action.threadId, action.pinned)
      return null
    case 'thread.archive':
      await projects.archiveChat(action.threadId)
      return null
    case 'thread.restore':
      await projects.restoreChat(action.threadId)
      return null
    case 'thread.rename':
      await projects.renameChat(action.threadId, action.title)
      return null
    case 'thread.diff':
      return thread(action.threadId).diff()
    case 'newChat.open':
      newChat?.open(action.projectPath)
      return null
    case 'newChat.set': {
      const { type: _type, ...patch } = action
      if (patch.sourceKey && patch.sourceKey !== newChat?.view().setup.sourceKey) {
        const defaults = catalog.defaults.get()
        const kept =
          defaults &&
          [defaults, ...(defaults.perSource ?? [])].find(
            (row) => sourceKey(row) === patch.sourceKey,
          )
        if (kept) {
          patch.access ??= kept.approval
          if (!patch.model && kept.model) patch.model = kept.model
          if (patch.model === kept.model) {
            if (kept.effort) patch.effort ??= kept.effort
            patch.tier ??= kept.serviceTier ?? null
          }
        }
      }
      newChat?.set(patch)
      return null
    }
    case 'delivery.check':
      return checkSaved(connection, action.threadId, action.submissionId)
    case 'newChat.prepare':
      if (!newChat) throw new Error('The app is still starting.')
      return newChat.prepare(action.projectPath)
    case 'newChat.start':
      if (!newChat) throw new Error('The app is still starting.')
      return newChat.start(action.text, action.attachments, action.prepared)
    case 'attachment.read':
      return connection.request('attachments.read', {
        threadId: action.threadId,
        path: action.path,
      })
    case 'project.browse':
      return connection.request('projects.browse', action.path ? { path: action.path } : {})
    case 'project.add':
      await projects.add(action.path)
      return null
    case 'commands.list': {
      const source = catalog.state.get().sources.find((entry) => entry.key === action.sourceKey)
      if (!source) return null
      return commands.list(
        {
          provider: source.provider,
          projectPath: action.projectPath,
          ...(action.threadId ? { threadId: action.threadId } : {}),
        },
        action.before,
      )
    }
    case 'attach':
      return connection.request(
        'attachments.saveImage',
        { mimeType: action.mimeType, data: action.data },
        120_000,
      )
  }
}

function receive(event: ActionEvent): void {
  let action: Action
  try {
    action = JSON.parse(event.action) as Action
  } catch {
    if (event.id) TasteUI.resolve(event.id, null, 'The app sent something it could not read.')
    return
  }
  void perform(action).then(
    (result) => event.id && TasteUI.resolve(event.id, JSON.stringify(result ?? null), null),
    (error: unknown) =>
      event.id &&
      TasteUI.resolve(
        event.id,
        null,
        action.type.startsWith('outbox.') && error instanceof IndeterminateError
          ? 'delivery_interrupted'
          : error instanceof UnconfirmedPrompt
            ? 'submission_unconfirmed'
            : message(error),
      ),
  )
}

// Fast Refresh re-runs this module in development; one bridge answers the screens.
const holder = globalThis as typeof globalThis & { __tastecodeBridge?: boolean }

/** Connects the screens to the phone's state: every change goes out, every request comes in. */
export function startBridge(): void {
  if (holder.__tastecodeBridge) return
  holder.__tastecodeBridge = true
  let revision = 0
  commands = new Commands(connection, () => update('commands', ++revision))
  connection.onOpen(() => {
    commands.reset()
    update('commands', ++revision)
  })
  reconcileStartedSources(pairing.get()?.key)
  let activeComputer = pairing.get()?.key
  pairing.subscribe(() => {
    if (activeComputer !== pairing.get()?.key) {
      activeComputer = pairing.get()?.key
      for (const thread of threads.values()) thread.close()
      threads.clear()
      sent.clear()
      update('link', linkView())
      newChat?.switchComputer(activeComputer)
    }
    commands.reset()
    reconcileStartedSources(pairing.get()?.key)
  })
  TasteUI.addListener('onAction', receive)
  const pushLink = () => update('link', linkView())
  connection.status.subscribe(pushLink)
  pairing.subscribe(pushLink)
  pushLink()
  // The visible list omits snoozed chats. Only a fresh, complete list may prune drafts.
  let previous: ReturnType<typeof projects.state.get>['projects'] | undefined
  const pruneDrafts = () => {
    const state = projects.state.get()
    if (state.status !== 'ready' || state.error || state.projects === previous) return
    previous = state.projects
    const ids = state.projects.flatMap((p) => p.sessions.map((s) => s.id))
    reconcileStartedSources(pairing.get()?.key, ids)
    update('draftKeys', ids)
  }
  projects.state.subscribe(pruneDrafts)
  pruneDrafts()
  let alertState: ReturnType<typeof alertChanges>['next'] | undefined
  // A normal reconnect establishes a silent baseline. A scheduled read
  // specifically asks what changed since the app went into the background.
  connection.onOpen(() => {
    if (!refreshingAlerts) alertState = undefined
  })
  let lastProjects: ReturnType<typeof projects.state.get>['projects'] | undefined
  const pushChats = () => {
    const state = projects.state.get()
    const view = chatsView(state, catalog.state.get().sources)
    update('chats', view)
    if (state.status === 'idle') alertState = undefined
    if (state.status !== 'ready' || state.error || lastProjects === state.projects) return
    lastProjects = state.projects
    const { next, batch } = alertChanges(alertState, view.chats)
    alertState = next
    TasteUI.update('alerts', JSON.stringify(batch))
  }
  projects.state.subscribe(pushChats)
  catalog.state.subscribe(pushChats)
  pushChats()
  const pushCatalog = () =>
    update('catalog', catalogView(catalog.state.get(), catalog.hidden.get()))
  catalog.state.subscribe(pushCatalog)
  catalog.hidden.subscribe(pushCatalog)
  pushCatalog()
  newChat = new NewChat((view) => update('newChat', view), activeComputer)
  newChat.flush()
  startAreas((name, value) => update(`area:${name}`, value))
}

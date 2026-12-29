import { preferences, whileWorking } from '../state/preferences'
import { catalog, connection, projects, pairing } from '../state/app'
import { isArchived } from '../state/projects'
import { sourceKey } from '../state/catalog'
import { prepareChat, nameChat, rememberNewChatChoice } from '../state/new-chat'
import { checkSaved } from '../state/delivery'
import { startedSources } from './open-thread'
import { sideChats } from './side-chats'
import type { AreaAction, AreaActions, AreaStart } from './areas'
import type { ResultOf } from '@harness/contracts'

function field(action: AreaAction, key: string) {
  const value = action[key]
  if (typeof value !== 'string') throw Error('Missing ' + key)
  return value
}
function connected(a: AreaAction) {
  if (connection.pairing?.key !== field(a, 'owner') || connection.status.get().phase !== 'open')
    throw Error('Wait for a connection to this computer.')
}
async function target(a: AreaAction) {
  connected(a)
  const { projects: list } = await connection.request('projects.list', {})
  connected(a)
  const threadId = field(a, 'threadId')
  // Validate the parent and its account, but deliver only to the temporary thread.
  const listedId = sideChats.get(threadId) ?? threadId
  const session = list.flatMap((p) => p.sessions).find((s) => s.id === listedId)
  if (threadId && (!session || isArchived(session, projects.state.get().sidebar)))
    throw Error('Chat deleted or archived. Check the chat.')
  const projectPath = field(a, 'projectPath')
  if (!threadId && !list.some((p) => p.path === projectPath))
    throw Error('Project missing. Check the project.')
  const key = field(a, 'source')
  if (
    session &&
    key &&
    sourceKey(session) !== key &&
    sourceKey({ ...session, accountId: undefined }) !== key
  )
    throw Error('The agent changed. Check the chat.')
  if (
    catalog.state.get().status !== 'ready' ||
    catalog.state.get().sources.some((s) => s.status === 'loading')
  )
    await catalog.load()
  connected(a)
  const source = catalog.state.get().sources.find((s) => s.key === key)
  if (
    key &&
    (!source ||
      source.status !== 'ready' ||
      (a.model && !source.models.some((m) => m.id === a.model)))
  )
    throw Error('Model unavailable. Check the model on the computer.')
  return source
}

export const actions: AreaActions = {
  'outbox.prepare': async (a) => {
    const source = await target(a)
    if (!source) throw Error('Choose a model first.')
    const { provider, agent, accountId, connectionId } = source
    const approval = field(a, 'access')
    if (
      approval !== 'ask' &&
      approval !== 'auto' &&
      approval !== 'auto-review' &&
      approval !== 'full'
    )
      throw Error('Check the access setting.')
    const choice: Parameters<typeof prepareChat>[0] = {
      projectPath: field(a, 'projectPath'),
      source: { provider, agent, accountId, connectionId },
      model: field(a, 'model') || undefined,
      effort: field(a, 'effort') || undefined,
      serviceTier: field(a, 'tier') || undefined,
      approval,
      isolate: a.isolate === true,
    }
    connected(a)
    const result = await prepareChat(choice, field(a, 'id'))
    // The screen moves to the new chat now, before the computer's list has it.
    startedSources.set(result.threadId, {
      source: source.key,
      project: choice.projectPath,
      title: field(a, 'text').trim().split('\n')[0]!.slice(0, 80),
    })
    connected(a)
    rememberNewChatChoice(choice)
    await nameChat(result.threadId, field(a, 'text')).catch(() => undefined)
    projects.refreshSoon()
    return result
  },
  'outbox.send': async (a) => {
    const threadId = field(a, 'threadId')
    const id = field(a, 'id')
    connected(a)
    if (a.retry) {
      const { received } = await checkSaved(connection, threadId, id)
      if (received) return
      if (received === null) throw Error('Check delivery on the computer before sending again.')
    }
    await target(a)
    connected(a)
    const settings = await connection.request('thread.settings', { threadId })
    if (settings.approval && a.access && settings.approval !== a.access)
      throw Error('Access changed. Check the chat on the computer.')
    connected(a)
    if (!Array.isArray(a.paths) || !a.paths.every((p) => typeof p === 'string'))
      throw Error('Check the pictures.')
    const reply = await connection.request('thread.sendTurn', {
      threadId,
      clientSubmissionId: id,
      text: field(a, 'text'),
      attachments: a.paths,
      ...(a.model ? { model: field(a, 'model') } : {}),
      ...(a.effort ? { effort: field(a, 'effort') } : {}),
      ...(a.tier ? { serviceTier: field(a, 'tier') } : {}),
      ...(a.plan === true ? { plan: true } : {}),
    })
    projects.touch(threadId)
    if (
      a.steer &&
      reply.queued &&
      connection.pairing?.key === a.owner &&
      connection.status.get().phase === 'open'
    )
      await connection
        .request('thread.steerQueuedTurn', { threadId, queuedTurnId: reply.queuedTurn.id })
        .catch(() => {})
  },
  'outbox.steer': async (a) => {
    connected(a)
    return connection.request('thread.steerQueuedTurn', {
      threadId: field(a, 'threadId'),
      queuedTurnId: field(a, 'id'),
    })
  },
  'outbox.continue': async (a) => {
    connected(a)
    const threadId = field(a, 'threadId')
    const queue = await connection.request('thread.queue', { threadId })
    if (!queue.queueUpdates || !queue.held || !queue.resetAt || typeof a.at !== 'number')
      throw Error('Check the queue on the computer.')
    connected(a)
    return connection.request('thread.moveQueuedTurn', {
      threadId,
      queuedTurnId: field(a, 'id'),
      direction: 'up',
      update: { continueAt: a.at },
    })
  },
  'outbox.edit': async (a) => {
    connected(a)
    const threadId = field(a, 'threadId')
    const queue = await connection.request('thread.queue', { threadId })
    if (!queue.queueUpdates) throw Error('Update Syntax on the computer to edit in place.')
    connected(a)
    return connection.request('thread.moveQueuedTurn', {
      threadId,
      queuedTurnId: field(a, 'id'),
      direction: 'up',
      update: { text: field(a, 'text') },
    })
  },
  'outbox.image': async (a) => {
    connected(a)
    const threadId = field(a, 'threadId')
    const data = field(a, 'data')
    if (data.length > 34_952_536) throw Error('Choose a picture of 25 MB or less.')
    const queue = await connection.request('thread.queue', { threadId })
    connected(a)
    if (!queue.queueUpdates || data.length <= 131072)
      return connection.request('attachments.saveImage', { mimeType: 'image/jpeg', data }, 120000)
    let offset = 0
    while (offset < data.length) {
      const part = data.slice(offset, offset + 131072)
      connected(a)
      const result = await connection.request(
        'attachments.saveImage',
        {
          mimeType: 'image/jpeg',
          data: part,
          piece: { id: field(a, 'upload'), offset, last: offset + part.length === data.length },
        },
        120000,
      )
      if (result.path) return result
      if (!result.next || result.next <= offset) throw Error('Picture upload stopped. Try again.')
      offset = result.next
    }
    throw Error('Picture upload failed. Try again.')
  },
}

export const start: AreaStart = (update) => {
  const sendBehavior = () => update('whileWorking', whileWorking())
  preferences.subscribe(sendBehavior)
  sendBehavior()
  const plans = () =>
    update(
      'queuePlans',
      catalog.state
        .get()
        .sources.filter((s) => s.capabilities?.plan !== undefined)
        .map((s) => s.key),
    )
  catalog.state.subscribe(plans)
  plans()
  const queues = new Map<string, ResultOf<'thread.queue'>>()
  const reads = new Map<string, symbol>()
  const publish = () => update('queues', Object.fromEntries(queues))
  let owner = pairing.get()?.key
  pairing.subscribe(() => {
    if (owner !== pairing.get()?.key) {
      owner = pairing.get()?.key
      queues.clear()
      reads.clear()
      publish()
    }
  })
  connection.on('thread.queue', (q) => {
    // An empty push also supersedes a read, even before the first list arrives.
    reads.delete(q.threadId)
    if (q.items.length) queues.set(q.threadId, q)
    else queues.delete(q.threadId)
    publish()
  })
  const refresh = async () => {
    const key = owner
    await projects.refresh()
    if (!key || key !== owner) return
    const sessions = projects.state.get().projects.flatMap((p) => p.sessions)
    for (const { id, status } of sessions) {
      if (status !== 'queued' && status !== 'working' && !queues.has(id)) continue
      if (key !== owner || connection.status.get().phase !== 'open') return
      const read = Symbol()
      reads.set(id, read)
      const q = await connection.request('thread.queue', { threadId: id }).catch(() => undefined)
      if (reads.get(id) !== read) continue
      reads.delete(id)
      if (!q || key !== owner) continue
      if (q.items.length) queues.set(id, q)
      else queues.delete(id)
    }
    publish()
  }
  connection.onOpen(() => void refresh())
  connection.onGap(() => void refresh())
}

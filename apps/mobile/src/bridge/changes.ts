import { catalog, connection, pairing, projects, sessions } from '../state/app'
import { sourceKey } from '../state/catalog'
import { checkoutRisk, deleteChat, review, sameFiles } from '../state/changes'
import { findSession } from '../state/projects'
import { modelFrom } from '../state/thread-model'
import { agentList, savedRows, transcriptRows } from '../view/changes'
import type { AreaAction, AreaActions, AreaStart } from './areas'
import { putBacks, restores, turnWrites, turnChanged } from './turn-undo'
import { startedSources } from './open-thread'
import { sideChats } from './side-chats'

function string(a: AreaAction, name: string) {
  const value = a[name]
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing ' + name)
  return value
}
function integer(a: AreaAction, name: string) {
  const value = a[name]
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error('Invalid ' + name)
  return value
}

const busy = new Set<string>()
const rejections = new Map<string, { undo: string; path: string }[]>()
const expected = new Map<string, { turnId: string; diff: string; version: string }>()
const request = connection.request.bind(connection)

function live() {
  if (connection.status.get().phase !== 'open')
    throw new Error('Wait for the computer to reconnect.')
}

function change(run: (a: AreaAction, threadId: string) => Promise<unknown>) {
  return async (a: AreaAction) => {
    live()
    const id = string(a, 'threadId')
    if (busy.has(id)) throw new Error('Wait for the previous change to finish.')
    busy.add(id)
    const writesTurn = a.type === 'changes.undoTurn' || a.type === 'changes.putBack'
    if (writesTurn) {
      turnWrites.add(id)
      turnChanged(id)
    }
    try {
      return await run(a, id)
    } finally {
      busy.delete(id)
      if (writesTurn) turnWrites.delete(id)
      if (writesTurn || a.type === 'changes.restore' || a.type === 'changes.undoRestore')
        turnChanged(id)
    }
  }
}

async function refresh(threadId: string) {
  projects.refreshSoon()
  await sessions.peek(threadId)?.load()
}

function currentTurn(threadId: string, turnId: string) {
  const state = sessions.peek(threadId)?.state.get()
  if (
    !state ||
    restores.get(threadId)?.length ||
    state.status !== 'ready' ||
    state.view.running ||
    Object.keys(state.view.turnStarted).at(-1) !== turnId
  ) {
    throw new Error('Only the newest completed turn can be undone.')
  }
}

function parent(threadId: string) {
  const found = findSession(projects.state.get().projects, threadId)
  if (!found) throw new Error('This chat is no longer on the computer’s list.')
  return found.session
}

async function agents(threadId: string) {
  const source = sourceKey(parent(threadId))
  const reads = catalog.state.get().sources.find((s) => s.key === source)
    ?.capabilities?.subagentTranscript
  const { subagents } = await request('thread.subagents', { threadId })
  return agentList(subagents, sessions.peek(threadId)?.state.get().view.items ?? [], !!reads)
}

export const actions: AreaActions = {
  'changes.diff': change(async (_, threadId) => ({
    diff: await request('thread.diff', { threadId }),
    rejection: rejections.get(threadId)?.at(-1),
  })),
  'changes.review': change(async (a, threadId) => {
    const { decision } = a
    if (decision !== 'accept' && decision !== 'reject') throw new Error('Unknown review decision.')
    const result = await review(connection, {
      threadId,
      decision,
      version: string(a, 'version'),
      path: string(a, 'path'),
      ...(a.hunkId === undefined ? {} : { hunkId: string(a, 'hunkId') }),
    })
    if ('undo' in result && result.undo) {
      const stack = rejections.get(threadId) ?? []
      stack.push({ undo: result.undo, path: string(a, 'path') })
      rejections.set(threadId, stack)
    }
    return { ...result, rejection: rejections.get(threadId)?.at(-1) }
  }),
  'changes.undoReview': change(async (a, threadId) => {
    const stack = rejections.get(threadId)
    const undo = string(a, 'undo')
    if (!stack || stack.at(-1)?.undo !== undo)
      throw new Error('Reload Changes before undoing this rejection.')
    const result = await request('thread.undoReview', { threadId, undo })
    stack.pop()
    return { ...result, rejection: stack.at(-1) }
  }),
  'changes.turn': change(async (a, threadId) => {
    const turnId = string(a, 'turnId')
    currentTurn(threadId, turnId)
    if (putBacks.get(threadId)?.turnId === turnId) return { putBack: true }
    const { diff, version } = await request('thread.turnDiff', { threadId, turnId })
    if (!version) throw Error('Update Syntax on your computer before undoing changes.')
    if (!diff) throw new Error('These changes can’t be undone any more.')
    currentTurn(threadId, turnId)
    // A turn patch can be very large. Only one confirmation can be on screen.
    expected.clear()
    expected.set(threadId, { turnId, diff, version })
    return {
      putBack: false,
      files: diff.match(/^diff --git .+$/gm)?.map((line) => line.split(' b/').pop()),
    }
  }),
  'changes.undoTurn': change(async (a, threadId) => {
    const turnId = string(a, 'turnId')
    currentTurn(threadId, turnId)
    const last = expected.get(threadId)
    if (!last || turnId !== last.turnId) throw new Error('Read these changes again first.')
    expected.delete(threadId)
    const { undo } = await request('thread.undoTurnChanges', {
      threadId,
      turnId,
      expectedDiff: last.diff,
      expectedVersion: last.version,
    })
    if (undo) putBacks.set(threadId, { turnId, undo })
    await refresh(threadId)
    return { putBack: !!undo }
  }),
  'changes.putBack': change(async (a, threadId) => {
    currentTurn(threadId, string(a, 'turnId'))
    const last = putBacks.get(threadId)
    if (!last || last.turnId !== string(a, 'turnId'))
      throw new Error('This undo can’t be put back any more.')
    try {
      await request('thread.putBackTurnChanges', { threadId, undo: last.undo })
    } catch (error) {
      if (/can[’']t be put back any more/i.test(String(error))) putBacks.delete(threadId)
      throw error
    }
    putBacks.delete(threadId)
    await refresh(threadId)
    return { putBack: false }
  }),
  'changes.checkpoints': change(async (_, threadId) => ({
    ...(await request('thread.checkpoints', { threadId })),
    canUndo: !!restores.get(threadId)?.length,
  })),
  'changes.since': change(async (a, threadId) => {
    const preview = await request('thread.changedSince', {
      threadId,
      checkpointId: integer(a, 'checkpointId'),
    })
    if (!preview.version) throw Error('Update Syntax on your computer before restoring files.')
    return preview
  }),
  'changes.restore': change(async (a, threadId) => {
    const checkpointId = integer(a, 'checkpointId')
    const before = connection.status.get()
    const { files, version } = await request('thread.changedSince', { threadId, checkpointId })
    if (
      !version ||
      version !== a.version ||
      !Array.isArray(a.files) ||
      !a.files.every((f) => typeof f === 'string') ||
      !sameFiles(a.files, files)
    )
      throw new Error('The files changed. Check the list again before restoring.')
    if (before !== connection.status.get())
      throw new Error('The connection changed. Check the files again.')
    live()
    const { undo } = await request('thread.restore', {
      threadId,
      checkpointId,
      expectedVersion: version,
    })
    expected.delete(threadId)
    putBacks.delete(threadId)
    rejections.delete(threadId)
    restores.set(threadId, [...(restores.get(threadId) ?? []), undo])
    await refresh(threadId)
  }),
  'changes.undoRestore': change(async (_, threadId) => {
    const stack = restores.get(threadId)
    const undo = stack?.at(-1)
    if (!undo) throw new Error('This restore can’t be undone any more.')
    await request('thread.undoRestore', { threadId, undo })
    stack?.pop()
    await refresh(threadId)
  }),
  'changes.work': change(async (_, threadId) => ({
    risk: checkoutRisk(await request('thread.unsavedWork', { threadId })),
  })),
  'changes.delete': change(async (a, threadId) => {
    await deleteChat(connection, threadId, string(a, 'risk'))
    await projects.refresh()
  }),
  'changes.snooze': change(async (a, threadId) => {
    const wakeAt = integer(a, 'wakeAt')
    if (wakeAt <= Date.now()) throw new Error('Choose a time in the future.')
    await request('thread.snooze', { threadId, wakeAt })
    await projects.refresh()
  }),
  'changes.wake': change(async (_, threadId) => {
    await request('thread.unsnooze', { threadId })
    await projects.refresh()
  }),
  'changes.keep': change(async (a, threadId) => {
    if (typeof a.keepActive !== 'boolean')
      throw new Error('Choose whether to keep this chat active.')
    await request('thread.setKeepActive', { threadId, keepActive: a.keepActive })
    await projects.refresh()
  }),
  'changes.rename': async (a) => {
    live()
    await request('projects.rename', { path: string(a, 'path'), name: string(a, 'name') })
    await projects.refresh()
  },
  'changes.remove': async (a) => {
    live()
    await request('projects.remove', { path: string(a, 'path') })
    await projects.refresh()
  },
  'changes.folder': async () => {
    live()
    const folder = await request('projects.createChatFolder', {})
    await projects.refresh()
    if (!projects.state.get().projects.some((p) => p.path === folder.path))
      throw new Error('The chat folder is not on the list yet. Refresh your projects.')
    return folder
  },
  'changes.mode': async (a) => {
    live()
    const days = integer(a, 'days')
    if (days < 0 || days > 90) throw new Error('Choose up to 90 days.')
    return request(
      'sidebar.updateSettings',
      days === 0 ? { mode: 'classic' } : { mode: 'inbox', autoSettleDays: days },
    )
  },
  'changes.continue': change(async (a, threadId) => {
    const session = parent(threadId)
    const workspacePath = string(a, 'path')
    if (!projects.state.get().projects.some((p) => p.path === workspacePath))
      throw new Error('This project is no longer on the list.')
    const { provider, agent, accountId, connectionId, model } = session
    const next = await request('thread.start', {
      provider,
      workspacePath,
      continueFrom: threadId,
      approval: 'ask',
      ...(agent ? { agent } : {}),
      ...(accountId ? { accountId } : {}),
      ...(connectionId ? { connectionId } : {}),
      ...(model ? { model } : {}),
    })
    startedSources.set(next.threadId, { source: sourceKey(session), project: workspacePath })
    await projects.refresh()
    return next
  }),
  'changes.agents': change((_, id) => agents(id)),
  'changes.transcript': change(async (a, threadId) => {
    const itemId = string(a, 'itemId')
    const agent = (await agents(threadId)).find((row) => row.itemId === itemId)
    if (!agent?.readable) throw new Error('This agent doesn’t keep its helpers’ conversations.')
    if (agent.child) {
      const history = await request('thread.history', { threadId: agent.child })
      const model = modelFrom(history.events, history.page?.opening)
      model.setRunning(history.running)
      return { rows: transcriptRows(model.view()), running: history.running }
    }
    const { items, omitted } = await request('thread.subagentTranscript', { threadId, itemId })
    return { rows: savedRows(items), omitted, running: agent.state === 'running' }
  }),
  'changes.side': change(async (_, parentThreadId) => {
    const chat = parent(parentThreadId)
    const started = {
      source: sourceKey(chat),
      project: findSession(projects.state.get().projects, parentThreadId)?.project.path ?? '',
    }
    const { threadId } = await request('sideChat.start', { parentThreadId, model: chat.model })
    startedSources.set(threadId, started)
    sideChats.set(threadId, parentThreadId)
    return { threadId }
  }),
  'changes.closeSide': change(async (_, threadId) => {
    if (!sideChats.has(threadId)) throw new Error('This side chat is no longer open.')
    await request('sideChat.close', { threadId })
    sideChats.delete(threadId)
    startedSources.delete(threadId)
  }),
}

export const start: AreaStart = (update) => {
  let owner = pairing.get()?.key
  pairing.subscribe(() => {
    if (owner === pairing.get()?.key) return
    owner = pairing.get()?.key
    rejections.clear()
    restores.clear()
    expected.clear()
    putBacks.clear()
    sideChats.clear()
    update('changes.mode', null)
  })
  connection.onOpen(() => {
    void request('sidebar.settings', {})
      .then((settings) => update('changes.mode', settings))
      .catch(() => undefined)
  })
  connection.on('sidebar.settings', (settings) => update('changes.mode', settings))
  let previous = projects.state.get().projects
  projects.state.subscribe(() => {
    const list = projects.state.get().projects
    if (previous === list) return
    previous = list
    update(
      'changes.folders',
      list.filter((p) => p.chat).map((p) => p.path),
    )
    update(
      'changes.kept',
      list.flatMap((p) =>
        p.sessions
          .filter((s) => s.lifecycle?.state === 'active' && s.lifecycle.keepActive)
          .map((s) => s.id),
      ),
    )
  })
  connection.on('thread.event', ({ threadId, event }) => {
    if (event.type === 'diff.updated' && event.diff) putBacks.delete(threadId)
    if (event.type !== 'turn.started') return
    expected.delete(threadId)
    putBacks.delete(threadId)
    rejections.delete(threadId)
    restores.delete(threadId)
  })
  // Side chats have a separate push channel. Ask the open session only for its missing tail.
  const scheduled = new Set<string>()
  connection.on('sideChat.event', ({ threadId }) => {
    if (!sideChats.has(threadId) || scheduled.has(threadId)) return
    scheduled.add(threadId)
    setTimeout(() => {
      scheduled.delete(threadId)
      void sessions.peek(threadId)?.resync()
    }, 180)
  })
}

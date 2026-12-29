import { beforeEach, describe, expect, it, vi } from 'vitest'

const { request, status, view, load, refresh } = vi.hoisted(() => ({
  request: vi.fn(),
  status: { phase: 'open' },
  load: vi.fn(),
  refresh: vi.fn(),
  view: { running: false, turnStarted: { first: 1, last: 2 }, items: [] },
}))
vi.mock('../state/app', () => ({
  connection: { request, status: { get: () => status } },
  projects: {
    refresh,
    refreshSoon: vi.fn(),
    state: {
      get: () => ({
        projects: [
          {
            path: 'a',
            sessions: [{ id: 'chat', provider: 'api', connectionId: 'connection', model: 'model' }],
          },
          { path: 'b', sessions: [] },
        ],
      }),
    },
  },
  sessions: { peek: () => ({ load, state: { get: () => ({ view, status: 'ready' }) } }) },
  catalog: { state: { get: () => ({ sources: [] }) } },
}))
vi.mock('../state/catalog', () => ({ sourceKey: () => 'source' }))
vi.mock('./open-thread', () => ({ startedSources: new Map() }))
import { followTurn, turnAction } from './turn-undo'
import { actions } from './changes'

const call = async (verb: string, fields: Record<string, unknown> = {}) => {
  const type = 'changes.' + verb
  return actions[type]!({ type, threadId: 'chat', ...fields })
}

beforeEach(() => {
  request.mockReset()
  status.phase = 'open'
  view.running = false
})

describe('changes bridge', () => {
  it('refuses writes while disconnected and invalid input while connected', async () => {
    status.phase = 'waiting'
    await expect(call('delete', { risk: 'dirty' })).rejects.toThrow('reconnect')
    status.phase = 'open'
    await expect(call('keep', { keepActive: 1 })).rejects.toThrow()
    await expect(call('review', { decision: 'discard' })).rejects.toThrow()
    await expect(call('snooze', { wakeAt: 1 })).rejects.toThrow()
    await expect(call('mode', { days: 91 })).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })

  it('undoes only the last turn with the exact patch and puts it back once', async () => {
    const turn = { turnId: 'last' }
    const state = {
      running: false,
      latestTurn: 'last',
      turnStatus: { last: 'completed' as const },
      lastDiff: { turnId: 'last', changed: false },
    }
    const action = () => turnAction('chat', state)
    const updates: boolean[] = []
    const stop = followTurn('chat', () => updates.push(action()?.busy ?? false))
    expect(action()).toMatchObject({ undone: true, putBack: false })
    expect(turnAction('chat', { ...state, latestTurn: 'new' })).toBeNull()
    expect(turnAction('chat', { ...state, running: true })).toBeNull()
    await expect(call('turn', { turnId: 'first' })).rejects.toThrow('newest')
    view.running = true
    await expect(call('turn', turn)).rejects.toThrow('newest')
    view.running = false
    const diff = 'diff --git a/name b/name\n+line'
    request.mockResolvedValueOnce({ diff, version: 'v' }).mockResolvedValueOnce({ undo: 'restore' })
    expect(await call('turn', turn)).toEqual({ putBack: false, files: ['name'] })
    expect(await call('undoTurn', turn)).toEqual({ putBack: true })
    expect(request).toHaveBeenLastCalledWith('thread.undoTurnChanges', {
      threadId: 'chat',
      ...turn,
      expectedDiff: diff,
      expectedVersion: 'v',
    })
    expect(action()).toMatchObject({ undone: true, putBack: true })
    expect(updates).toEqual([true, false])
    expect(await call('turn', turn)).toEqual({ putBack: true })
    await call('putBack', turn)
    expect(action()?.putBack).toBe(false)
    stop()
    expect(request).toHaveBeenLastCalledWith('thread.putBackTurnChanges', {
      threadId: 'chat',
      undo: 'restore',
    })
    await expect(call('putBack', turn)).rejects.toThrow()
    expect(load).toHaveBeenCalled()
  })

  it('stops if more files would be restored, then undoes the confirmed restore', async () => {
    request.mockResolvedValueOnce({ files: ['a', 'b'], version: 'first' })
    await expect(
      call('restore', { files: ['a'], checkpointId: 3, version: 'first' }),
    ).rejects.toThrow('files changed')
    expect(request).toHaveBeenCalledTimes(1)
    request.mockResolvedValueOnce({ files: ['a'], version: 'second' })
    await expect(
      call('restore', { files: ['a'], checkpointId: 3, version: 'first' }),
    ).rejects.toThrow('files changed')
    expect(request).toHaveBeenCalledTimes(2)
    request
      .mockResolvedValueOnce({ files: ['a'], version: 'second' })
      .mockResolvedValueOnce({ undo: 'back' })
    await call('restore', { files: ['a'], checkpointId: 3, version: 'second' })
    expect(request).toHaveBeenLastCalledWith('thread.restore', {
      threadId: 'chat',
      checkpointId: 3,
      expectedVersion: 'second',
    })
    expect(
      turnAction('chat', {
        running: false,
        latestTurn: 'last',
        turnStatus: { last: 'completed' },
        lastDiff: { turnId: 'last', changed: true },
      }),
    ).toBeNull()
    await call('undoRestore')
    expect(request).toHaveBeenLastCalledWith('thread.undoRestore', {
      threadId: 'chat',
      undo: 'back',
    })
    await expect(call('undoRestore')).rejects.toThrow()
  })

  it('does not duplicate a pending action', async () => {
    const first = call('wake')
    await expect(call('wake')).rejects.toThrow('previous')
    await first
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('continues a direct connection in an existing project and keeps the original chat', async () => {
    await expect(call('continue', { path: 'gone' })).rejects.toThrow()
    request.mockResolvedValueOnce({ threadId: 'next' })
    await call('continue', { path: 'b' })
    expect(request).toHaveBeenCalledWith('thread.start', {
      provider: 'api',
      connectionId: 'connection',
      model: 'model',
      workspacePath: 'b',
      approval: 'ask',
      continueFrom: 'chat',
    })
  })

  it('only closes a side chat that it opened', async () => {
    await expect(call('closeSide')).rejects.toThrow()
    request.mockResolvedValueOnce({ threadId: 'side' })
    await call('side')
    expect(request).toHaveBeenCalledWith('sideChat.start', {
      parentThreadId: 'chat',
      model: 'model',
    })
    await call('closeSide', { threadId: 'side' })
    expect(request).toHaveBeenLastCalledWith('sideChat.close', { threadId: 'side' })
  })

  it('keeps archive and snooze choices on the computer', async () => {
    const wakeAt = Date.now() + 100000
    await call('snooze', { wakeAt })
    expect(request).toHaveBeenCalledWith('thread.snooze', { threadId: 'chat', wakeAt })
    await call('mode', { days: 7 })
    expect(request).toHaveBeenLastCalledWith('sidebar.updateSettings', {
      mode: 'inbox',
      autoSettleDays: 7,
    })
    await call('mode', { days: 0 })
    expect(request).toHaveBeenLastCalledWith('sidebar.updateSettings', { mode: 'classic' })
    expect(refresh).toHaveBeenCalled()
  })
})

it('keeps both undo tokens when the review closes and opens again', async () => {
  const change = { version: 'v', path: 'file', decision: 'reject' }
  const diff = { version: 'next', files: [] }
  request
    .mockResolvedValueOnce({ diff, undo: 'a' })
    .mockResolvedValueOnce({ diff, undo: 'b' })
    .mockResolvedValueOnce(diff)
    .mockResolvedValueOnce({ diff })
  await call('review', change)
  await call('review', { ...change, path: 'second' })
  expect(await call('diff')).toMatchObject({ rejection: { path: 'second', undo: 'b' } })
  await expect(call('undoReview', { undo: 'a' })).rejects.toThrow('Reload')
  expect(await call('undoReview', { undo: 'b' })).toMatchObject({
    rejection: { path: 'file', undo: 'a' },
  })
})

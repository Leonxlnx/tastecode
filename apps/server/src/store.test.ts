import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from './sqlite.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ItemTypeSchema, type DomainEvent, type ItemType } from '@harness/contracts'
import { providerOffered, takeEdition } from './provider-edition.js'
import { Store } from './store.js'

let store: Store

beforeEach(() => {
  store = new Store(':memory:')
})

const message = (text: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id: `i-${text}`,
    turnId: 't1',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    text,
    createdAt: 0,
  },
})

/** The kept replay of the chat as it was at `seq`. */
const replayAt = (from: Store, threadId: string, seq: number) => {
  const base = from.replaySnapshotBase(threadId)
  return base?.seq === seq ? base.entries : undefined
}

const userMessage = (id: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId: 't1',
    type: 'message',
    role: 'user',
    status: 'completed',
    text: 'hello',
    createdAt: 0,
  },
})

const usage = (totalTokens: number, costUsd?: number, cumulative = false): DomainEvent => ({
  type: 'usage.updated',
  usage: {
    inputTokens: totalTokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens,
    ...(cumulative ? { cumulative: true } : {}),
    ...(costUsd === undefined ? {} : { costUsd }),
  },
})

const lifecycleItem = (
  id: string,
  turnId: string,
  type: ItemType,
  status: 'started' | 'completed' = 'started',
): DomainEvent => ({
  type: status === 'started' ? 'item.started' : 'item.completed',
  item: { id, turnId, type, status, text: `${status} ${type}`, createdAt: 2 },
})

const userInput = (id: string, turnId: string): DomainEvent => ({
  type: 'user_input.requested',
  request: {
    id,
    turnId,
    questions: [
      {
        id: 'choice',
        header: 'Choice',
        question: 'Continue?',
        allowOther: false,
        secret: false,
        options: [{ label: 'Yes', description: 'Continue the work.' }],
      },
    ],
    autoResolutionMs: null,
    createdAt: 3,
  },
})

describe('ephemeral Side chats', () => {
  it('keeps Side chats addressable without listing or indexing them', () => {
    store.addProject('/repo')
    store.addThread({ id: 'main', projectPath: '/repo', provider: 'codex', title: 'Main' })
    store.addThread({
      id: 'side',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Side chat',
      ephemeral: true,
      parentThreadId: 'main',
    })
    store.append('side', message('private side answer'))

    expect(store.thread('side')).toMatchObject({ ephemeral: true, parentThreadId: 'main' })
    expect(store.threads('/repo').map((thread) => thread.id)).toEqual(['main'])
    const sidebar = store.sidebarThreads()
    expect(sidebar).toEqual([
      expect.objectContaining({
        id: 'main',
        projectPath: '/repo',
        lifecycle: { state: 'active', keepActive: false },
      }),
    ])
    expect(sidebar[0]).not.toHaveProperty('providerSessionId')
    expect(sidebar[0]).not.toHaveProperty('worktreePath')
    expect(store.sidebarThreads()).toBe(sidebar)
    // A sub-agent chat is not listed either, so the list is not read again.
    store.addThread({
      id: 'sub-agent',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Sub-agent',
      ephemeral: true,
      ownerThreadId: 'main',
    })
    expect(store.sidebarThreads()).toBe(sidebar)
    store.renameThread('main', 'Renamed')
    expect(store.sidebarThreads()).not.toBe(sidebar)
    expect(store.sidebarThreads()[0]?.title).toBe('Renamed')
    expect(store.searchSessions({ query: 'private side answer' }).results).toEqual([])
  })

  it('purges a crashed Side chat when the store reopens', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-side-chat-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'main', projectPath: '/repo', provider: 'codex', title: 'Main' })
    seeded.addThread({
      id: 'side',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Side chat',
      ephemeral: true,
      parentThreadId: 'main',
    })
    seeded.append('side', message('temporary'))
    seeded.close()

    const reopened = new Store(file)
    try {
      expect(reopened.thread('main')).toBeDefined()
      expect(reopened.thread('side')).toBeUndefined()
      expect(reopened.history('side')).toEqual([])
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('feedback ledger', () => {
  it('keeps the send ledger across a restart in the shared settings table', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-feedback-ledger-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    expect(seeded.feedbackLedger()).toBeUndefined()
    seeded.setFeedbackLedger('{"sent":[1]}')
    seeded.setFeedbackLedger('{"sent":[1,2]}')
    seeded.close()

    const reopened = new Store(file)
    try {
      expect(reopened.feedbackLedger()).toBe('{"sent":[1,2]}')
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('model list snapshot', () => {
  it('keeps the last good model lists across a restart in the shared settings table', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-model-lists-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    expect(seeded.modelListSnapshot()).toBeUndefined()
    seeded.setModelListSnapshot('{"version":1,"lists":[]}')
    seeded.close()

    const reopened = new Store(file)
    try {
      expect(reopened.modelListSnapshot()).toBe('{"version":1,"lists":[]}')
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('limit snapshot', () => {
  it('keeps the last full limit reads across a restart in the shared settings table', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-snapshot-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    expect(seeded.limitSnapshot()).toBeUndefined()
    seeded.setLimitSnapshot('{"version":1,"sources":[]}')
    seeded.close()

    const reopened = new Store(file)
    try {
      expect(reopened.limitSnapshot()).toBe('{"version":1,"sources":[]}')
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('the name of a project', () => {
  it('is its folder, and the letter of a drive that has none', () => {
    const names = (paths: string[]) => {
      for (const one of paths) store.addProject(one)
      return Object.fromEntries(store.projects().map((project) => [project.path, project.name]))
    }
    expect(names(['/work/site', 'D:\\', '/'])).toEqual({
      '/work/site': 'site',
      'D:\\': 'D:',
      '/': '/',
    })
  })
})

describe('sidebar thread snapshots', () => {
  it('keeps earlier snapshots immutable across a batch and a mid-batch read', () => {
    store.addProject('/repo')
    store.addThread({ id: 'first', projectPath: '/repo', provider: 'codex', title: 'First' })
    store.addThread({ id: 'second', projectPath: '/repo', provider: 'codex', title: 'Second' })
    const initial = store.sidebarThreads()
    let middle: ReturnType<Store['sidebarThreads']> | undefined

    store.batchSidebarThreadUpdates(() => {
      store.touchThread('first', true, 10)
      middle = store.sidebarThreads()
      store.touchThread('second', true, 20)
    })
    const final = store.sidebarThreads()
    const unread = (threads: ReturnType<Store['sidebarThreads']>) =>
      Object.fromEntries(threads.map((thread) => [thread.id, thread.unread]))

    expect(unread(initial)).toEqual({ first: false, second: false })
    expect(middle && unread(middle)).toEqual({ first: true, second: false })
    expect(unread(final)).toEqual({ first: true, second: true })
    expect(middle).not.toBe(initial)
    expect(final).not.toBe(middle)
  })

  it('updates one cached row across every sidebar mutation', () => {
    store.addProject('/repo')
    store.addThread({
      id: 'main',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Main',
      createdAt: 1,
      worktreePath: '/repo-worktree',
      worktreeBranch: 'feature/work',
    })
    const initial = store.sidebarThreads()

    store.renameThread('main', 'Renamed')
    store.setThreadPinned('main', true)
    store.touchThread('main', true, 10)
    expect(initial[0]).toMatchObject({ title: 'Main', pinned: false, unread: false })
    expect(store.sidebarThreads()).toEqual([
      expect.objectContaining({
        title: 'Renamed',
        pinned: true,
        unread: true,
        worktreeBranch: 'feature/work',
        lastActiveAt: 10,
      }),
    ])
    expect(store.sidebarThreads()).not.toBe(initial)

    store.markThreadRead('main')
    expect(store.sidebarThreads()[0]?.unread).toBe(false)
    store.snoozeThread('main', 30, 20)
    expect(store.sidebarThreads()[0]?.lifecycle).toEqual({
      state: 'snoozed',
      snoozedAt: 20,
      wakeAt: 30,
    })
    store.activateThread('main', 40)
    store.setThreadKeepActive('main', true, 50)
    expect(store.sidebarThreads()[0]?.lifecycle).toEqual({
      state: 'active',
      keepActive: true,
      wokeAt: 40,
    })
    store.forgetWorktree('main')
    expect(store.sidebarThreads()[0]).not.toHaveProperty('worktreeBranch')
    store.closeThread('main')
    expect(store.sidebarThreads()[0]?.closedAt).toBeTypeOf('number')

    store.addThread({
      id: 'second',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Second',
      createdAt: 2,
    })
    expect(store.sidebarThreads().map((thread) => thread.id)).toEqual(['second', 'main'])
    store.deleteThread('second')
    expect(store.sidebarThreads().map((thread) => thread.id)).toEqual(['main'])
  })
})

describe('retained thread metadata', () => {
  it('stays exact across every thread mutation', () => {
    store.addProject('/repo')
    const added = store.addThread({
      id: 'main',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Main',
      createdAt: 1,
      worktreePath: '/repo-worktree',
      worktreeBranch: 'feature/work',
    })

    expect(store.thread('main')).toBe(added)
    store.renameThread('main', 'Renamed')
    store.setThreadPinned('main', true)
    store.setProviderSessionId('main', 'provider-session')
    store.touchThread('main', true, 10)
    expect(store.thread('main')).toMatchObject({
      title: 'Renamed',
      pinned: true,
      providerSessionId: 'provider-session',
      unread: true,
      lastActiveAt: 10,
    })

    store.markThreadRead('main')
    store.settleThread('main', 'manual', 20)
    expect(store.thread('main')).toMatchObject({
      unread: false,
      lifecycle: { state: 'settled', settledAt: 20, reason: 'manual' },
    })

    store.snoozeThread('main', 40, 30)
    expect(store.thread('main')?.lifecycle).toEqual({
      state: 'snoozed',
      snoozedAt: 30,
      wakeAt: 40,
    })
    store.activateThread('main', 50)
    store.setThreadKeepActive('main', true, 60)
    expect(store.thread('main')?.lifecycle).toEqual({
      state: 'active',
      keepActive: true,
      wokeAt: 50,
    })

    store.forgetWorktree('main')
    expect(store.thread('main')).not.toHaveProperty('worktreePath')
    expect(store.thread('main')).not.toHaveProperty('worktreeBranch')
    store.closeThread('main')
    expect(store.thread('main')?.closedAt).toBeTypeOf('number')
    store.deleteThread('main')
    expect(store.thread('main')).toBeUndefined()
  })

  it('replaces a retained missing entry when that thread is added', () => {
    store.addProject('/repo')
    expect(store.thread('later')).toBeUndefined()

    const added = store.addThread({
      id: 'later',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Later',
    })

    expect(store.thread('later')).toBe(added)
  })
})

describe('chat settings', () => {
  it('keeps one setup per chat beside its access level, and drops it with the chat', () => {
    store.addProject('/repo')
    store.addThread({ id: 'main', projectPath: '/repo', provider: 'codex', title: 'Main' })
    expect(store.threadSettings('main')).toEqual({})

    store.setThreadSettings('main', { model: 'gpt-5.5', effort: 'high', serviceTier: 'fast' })
    store.setThreadApproval('main', 'auto')
    expect(store.threadSettings('main')).toEqual({
      model: 'gpt-5.5',
      effort: 'high',
      serviceTier: 'fast',
      approval: 'auto',
    })

    // A new setup replaces the old one whole: no effort means the model's default.
    store.setThreadSettings('main', { model: '' })
    expect(store.threadSettings('main')).toEqual({ model: '', approval: 'auto' })

    store.deleteThread('main')
    expect(store.threadSettings('main')).toEqual({})
  })
})

it("names each chat's model in the sidebar list and follows a change", () => {
  store.addProject('/repo')
  store.addThread({ id: 'main', projectPath: '/repo', provider: 'codex', title: 'Main' })
  store.addThread({ id: 'other', projectPath: '/repo', provider: 'codex', title: 'Other' })
  expect(store.sidebarThreads().find((thread) => thread.id === 'main')).not.toHaveProperty('model')
  const other = store.sidebarThreads().find((thread) => thread.id === 'other')
  store.setThreadSettings('main', { model: 'gpt-5.5' })
  expect(store.sidebarThreads().find((thread) => thread.id === 'main')?.model).toBe('gpt-5.5')
  // Only that chat's row changes; the list is not read again.
  expect(store.sidebarThreads().find((thread) => thread.id === 'other')).toBe(other)
  const listed = store.sidebarThreads()
  store.setThreadSettings('main', { model: 'gpt-5.5', effort: 'high' })
  expect(store.sidebarThreads()).toBe(listed)
  store.setThreadSettings('main', { model: 'gpt-5.4-mini' })
  expect(store.sidebarThreads().find((thread) => thread.id === 'main')?.model).toBe('gpt-5.4-mini')
  // An empty model is the provider's own default; the list names none.
  store.setThreadSettings('main', { model: '' })
  expect(store.sidebarThreads().find((thread) => thread.id === 'main')).not.toHaveProperty('model')
  expect(store.sidebarThreads().find((thread) => thread.id === 'other')).not.toHaveProperty('model')
})

describe('hidden models', () => {
  it('keeps the picker’s hidden choice keys and survives a damaged record', () => {
    expect(store.hiddenModels()).toEqual([])
    store.setHiddenModels(['claude-code:claude-sonnet-5', 'codex:gpt-5.4'])
    expect(store.hiddenModels()).toEqual(['claude-code:claude-sonnet-5', 'codex:gpt-5.4'])
    store.setHiddenModels([])
    expect(store.hiddenModels()).toEqual([])
  })
})

describe('provider roster', () => {
  it('is null until a desktop saves one, and keeps an empty one', () => {
    expect(store.providerRoster()).toBeNull()
    store.setProviderRoster(['codex', 'acp:kimi'])
    expect(store.providerRoster()).toEqual(['codex', 'acp:kimi'])
    store.setProviderRoster([])
    expect(store.providerRoster()).toEqual([])
  })
})

describe('composer defaults', () => {
  it('is null until a desktop saves one, and keeps the latest selection', () => {
    expect(store.composerDefaults()).toBeNull()
    const selection = {
      provider: 'claude-code' as const,
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      approval: 'full' as const,
    }
    store.setComposerDefaults(selection)
    expect(store.composerDefaults()).toEqual(selection)
  })
})

describe('files attached to messages', () => {
  const sent = (id: string, attachments: string[]): DomainEvent => {
    const event = userMessage(id)
    if (event.type !== 'item.completed') throw new Error('a message was expected')
    return { ...event, item: { ...event.item, attachments } }
  }

  it('lists what a chat attached, and tells what no chat names any more', async () => {
    store.addProject('/repo')
    for (const id of ['one', 'two'])
      store.addThread({ id, projectPath: '/repo', provider: 'codex', title: id })
    store.append('one', sent('a', ['/data/attachments/a.png', '/data/attachments/b.png']))
    store.append('one', userMessage('plain'))
    store.enqueueQueuedTurn({
      id: 'q',
      threadId: 'one',
      text: 'later',
      attachments: ['/data/attachments/c.png'],
      options: {},
      createdAt: 1,
    })
    store.append('two', sent('d', ['/data/attachments/b.png']))

    const attached = store.threadAttachments('one')
    expect(attached.map((file) => path.basename(file))).toEqual(['a.png', 'b.png', 'c.png'])
    expect(store.unnamedAttachments(attached)).toEqual([])
    expect(store.threadAttachments('none')).toEqual([])

    store.beginThreadDelete('one')
    await store.finishThreadDeletes()
    expect(store.unnamedAttachments(attached)).toEqual([
      '/data/attachments/a.png',
      '/data/attachments/c.png',
    ])
  })

  it('counts a deleted chat as naming no file before its rows are removed', async () => {
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'one' })
    store.append('one', sent('a', ['/data/attachments/a.png']))
    const attached = store.threadAttachments('one')
    expect(store.unnamedAttachments(attached)).toEqual([])

    // The server asks right after this call; the rows go in batches later.
    store.beginThreadDelete('one')
    expect(store.unnamedAttachments(attached)).toEqual(['/data/attachments/a.png'])
    await store.finishThreadDeletes()
    expect(store.unnamedAttachments(attached)).toEqual(['/data/attachments/a.png'])
  })

  it('keeps a file of a deleted chat that a live chat names too', () => {
    store.addProject('/repo')
    for (const id of ['one', 'sent', 'waiting'])
      store.addThread({ id, projectPath: '/repo', provider: 'codex', title: id })
    const files = ['a.png', 'b.png', 'c.png'].map((name) => `/data/attachments/${name}`)
    store.append('one', sent('a', files))
    store.append('sent', sent('b', [files[1]!]))
    store.enqueueQueuedTurn({
      id: 'q',
      threadId: 'waiting',
      text: 'later',
      attachments: [files[2]!],
      options: {},
      createdAt: 1,
    })

    store.beginThreadDelete('one')
    expect(store.unnamedAttachments(files)).toEqual([files[0]])
    // The last chat that names a file takes it along.
    store.beginThreadDelete('sent')
    expect(store.unnamedAttachments(files)).toEqual([files[0], files[1]])
  })
})

describe('durable queued turns', () => {
  const queued = (id: string, text = 'Repeat this.') => ({
    id,
    threadId: 'thread-1',
    clientSubmissionId: id,
    text,
    attachments: [`C:\\private\\${id}.png`],
    options: { model: `model-${id}`, serviceTier: 'fast' },
    createdAt: Number(id.at(-1)?.charCodeAt(0)),
  })

  it('remembers the new chat and explicit removal after the phone loses a reply', () => {
    store.addProject('/repo')
    store.addThread(
      { id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Started' },
      'local:first',
    )
    expect(store.startedChat('local:first')).toBe('thread-1')
    expect(() =>
      store.addThread(
        { id: 'duplicate', projectPath: '/repo', provider: 'codex', title: 'Other' },
        'local:first',
      ),
    ).toThrow()
    expect(store.thread('duplicate')).toBeUndefined()
    store.enqueueQueuedTurn(queued('local:first'))
    expect(store.deleteQueuedTurn('thread-1', 'local:first')).toBe(true)
    expect(store.removedPrompt('thread-1', 'local:first')).toBe(true)
    expect(store.removedPrompt('thread-1', 'local:other')).toBe(false)
  })

  it('keeps phone receipts when Stop All clears waiting and dispatching prompts', () => {
    store.addProject('/repo')
    store.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Queue' })
    store.enqueueQueuedTurn(queued('local:first'))
    store.enqueueQueuedTurn(queued('local:next'))
    store.claimQueuedTurn('thread-1', 'local:first', 'normal')
    store.clearAllQueuedTurns()
    expect(store.removedPrompt('thread-1', 'local:first')).toBe(true)
    expect(store.removedPrompt('thread-1', 'local:next')).toBe(true)
  })

  it('serializes competing edits and moves without replacing the files or a claimed row', () => {
    store.addProject('/repo')
    store.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Queue' })
    for (const id of ['a', 'b', 'c']) store.enqueueQueuedTurn(queued(id))
    store.updateQueuedTurn('thread-1', 'c', { text: 'phone' })
    store.updateQueuedTurn('thread-1', 'c', { index: 0 })
    store.updateQueuedTurn('thread-1', 'c', { text: 'desktop' })
    expect(store.queuedTurns('thread-1').map((t) => t.id)).toEqual(['c', 'a', 'b'])
    expect(store.queuedTurns('thread-1')[0]).toMatchObject(queued('c', 'desktop'))
    expect(store.claimQueuedTurn('thread-1', 'c', 'normal')).toMatchObject(queued('c', 'desktop'))
    expect(() => store.updateQueuedTurn('thread-1', 'c', { text: 'late' })).toThrow(
      'already started',
    )
    expect(store.restoreQueuedTurn('thread-1', 'c')).toBe(true)
    expect(store.queuedTurns('thread-1')[0]?.text).toBe('desktop')
  })

  it('reuses queued thread ids and invalidates them across state changes', () => {
    store.addProject('/repo')
    store.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Queue' })
    const empty = store.queuedThreadIds()
    expect(store.queuedThreadIds()).toBe(empty)

    store.enqueueQueuedTurn(queued('submission-a'))
    const present = store.queuedThreadIds()
    expect(present).not.toBe(empty)
    expect([...present]).toEqual(['thread-1'])
    expect(store.queuedThreadIds()).toBe(present)

    expect(store.claimQueuedTurn('thread-1', 'submission-a', 'normal')).toBeDefined()
    expect(store.queuedThreadIds()).toEqual(new Set())
    expect(store.restoreQueuedTurn('thread-1', 'submission-a')).toBe(true)
    expect(store.queuedThreadIds()).toEqual(new Set(['thread-1']))
    expect(store.deleteQueuedTurn('thread-1', 'submission-a')).toBe(true)
    expect(store.queuedThreadIds()).toEqual(new Set())
  })

  it('forgets the queue of a deleted chat and its sub-agent chats', () => {
    store.addProject('/repo')
    for (const id of ['thread-1', 'other']) {
      store.addThread({ id, projectPath: '/repo', provider: 'codex', title: id })
    }
    for (const [id, owner] of [
      ['child', 'thread-1'],
      ['staged-child', 'other'],
    ] as const) {
      store.addThread({
        id,
        projectPath: '/repo',
        provider: 'codex',
        title: id,
        ownerThreadId: owner,
      })
    }
    for (const threadId of ['child', 'staged-child']) {
      store.enqueueQueuedTurn({ ...queued('submission-a'), threadId })
    }
    expect(store.queuedThreadIds()).toEqual(new Set(['child', 'staged-child']))

    store.closeThread('thread-1')
    expect(store.queuedThreadIds()).toEqual(new Set(['child', 'staged-child']))
    store.deleteThread('thread-1')
    expect(store.queuedThreadIds()).toEqual(new Set(['staged-child']))
    store.closeThread('other')
    expect(store.queuedThreadIds()).toEqual(new Set(['staged-child']))
    store.beginThreadDelete('other')
    expect(store.queuedThreadIds()).toEqual(new Set())
  })

  it('keeps the queued chat ids when a chat without a queue is deleted', () => {
    store.addProject('/repo')
    for (const id of ['thread-1', 'plain', 'staged']) {
      store.addThread({ id, projectPath: '/repo', provider: 'codex', title: id })
    }
    store.enqueueQueuedTurn(queued('submission-a'))
    const present = store.queuedThreadIds()
    store.deleteThread('plain')
    store.beginThreadDelete('staged')
    expect(store.queuedThreadIds()).toBe(present)
    expect([...present]).toEqual(['thread-1'])
  })

  it('replays exact records and mutations in order after a restart', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-queued-turns-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Queue' })

    seeded.enqueueQueuedTurn(queued('submission-a'))
    seeded.enqueueQueuedTurn(queued('submission-b'))
    seeded.moveQueuedTurn('thread-1', 'submission-b', 'up')
    seeded.deleteQueuedTurn('thread-1', 'submission-a')
    seeded.enqueueQueuedTurn(queued('submission-c', 'Third.'))
    expect(seeded.claimQueuedTurn('thread-1', 'submission-b', 'steer')?.intent).toBe('steer')
    // A transcript beside the queue: replay must not parse it (two parses below, one per row).
    // Each append commits to the file, which a busy Windows runner made take 20 s for 1,000.
    for (let index = 0; index < 20; index += 1) {
      seeded.append('thread-1', message(`old transcript delta ${index}`))
    }
    seeded.close()

    const restarted = new Store(file)
    try {
      const parse = vi.spyOn(JSON, 'parse')
      const replayed = restarted.queuedTurns('thread-1')
      expect(parse).toHaveBeenCalledTimes(2)
      parse.mockRestore()
      expect(replayed.map(({ id, text, intent }) => [id, text, intent])).toEqual([
        ['submission-b', 'Repeat this.', 'normal'],
        ['submission-c', 'Third.', 'normal'],
      ])
      expect(replayed[0]).toMatchObject(queued('submission-b'))
      expect(restarted.hasQueuedSubmission('thread-1', 'submission-b')).toBe(true)
      expect(restarted.hasQueuedSubmission('thread-1', 'missing')).toBe(false)
    } finally {
      restarted.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('keeps no unread queue mutation log and drains one an older build wrote', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-queued-log-'))
    const file = path.join(dir, 'harness.db')
    const logRows = () => {
      const raw = new DatabaseSync(file)
      try {
        const row = raw.prepare('SELECT count(*) AS count FROM queued_turn_events').get()
        return Number((row as { count: number }).count)
      } finally {
        raw.close()
      }
    }
    try {
      const seeded = new Store(file)
      seeded.addProject('/repo')
      seeded.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Queue' })
      seeded.enqueueQueuedTurn(queued('submission-a'))
      seeded.enqueueQueuedTurn(queued('submission-b'))
      seeded.moveQueuedTurn('thread-1', 'submission-b', 'up')
      seeded.deleteQueuedTurn('thread-1', 'submission-a')
      seeded.close()
      expect(logRows()).toBe(0)

      const raw = new DatabaseSync(file)
      const insert = raw.prepare(
        `INSERT INTO queued_turn_events (thread_id, queue_id, at, mutation, payload)
         VALUES ('thread-1', 'submission-a', 1, 'enqueue', '{}')`,
      )
      for (let index = 0; index < 30; index += 1) insert.run()
      raw.close()

      // It can be long: opening the store leaves it to the clean-ups after a start.
      const restarted = new Store(file)
      expect(restarted.queuedTurns('thread-1').map(({ id }) => id)).toEqual(['submission-b'])
      expect(logRows()).toBe(30)
      await restarted.removeQueuedTurnLog()
      restarted.close()
      expect(logRows()).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('restores rejected claims and permanently completes accepted ones', () => {
    store.addProject('/repo')
    store.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'api', title: 'Queue' })
    store.enqueueQueuedTurn(queued('submission-1', 'Try this.'))
    expect(store.queuedThreadIds()).toEqual(new Set(['thread-1']))

    expect(store.claimQueuedTurn('thread-1', 'submission-1', 'normal')).toMatchObject({
      id: 'submission-1',
      intent: 'normal',
    })
    expect(store.queuedThreadIds()).toEqual(new Set())
    expect(store.deleteQueuedTurn('thread-1', 'submission-1')).toBe(false)
    expect(store.restoreQueuedTurn('thread-1', 'submission-1')).toBe(true)
    expect(store.queuedThreadIds()).toEqual(new Set(['thread-1']))
    expect(store.completeQueuedTurn('thread-1', 'submission-1')).toBe(false)
    expect(store.queuedTurns('thread-1').map(({ id }) => id)).toEqual(['submission-1'])

    store.claimQueuedTurn('thread-1', 'submission-1', 'normal')
    store.completeQueuedTurn('thread-1', 'submission-1')
    expect(store.queuedThreadIds()).toEqual(new Set())
    expect(store.queuedTurns('thread-1')).toEqual([])
    expect(store.hasQueuedSubmission('thread-1', 'submission-1')).toBe(false)
  })

  it('persists the queued channel and reads rows written before it existed', () => {
    store.addProject('/repo')
    store.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Queue' })
    store.enqueueQueuedTurn({ ...queued('submission-side'), channel: 'side' })
    store.enqueueQueuedTurn(queued('submission-legacy'))

    const replayed = store.queuedTurns('thread-1')
    expect(replayed.find(({ id }) => id === 'submission-side')).toMatchObject({ channel: 'side' })
    expect(replayed.find(({ id }) => id === 'submission-legacy')).not.toHaveProperty('channel')

    expect(store.claimQueuedTurn('thread-1', 'submission-side', 'steer')).toMatchObject({
      channel: 'side',
      intent: 'steer',
    })
    expect(store.restoreQueuedTurn('thread-1', 'submission-side')).toBe(true)
    expect(store.queuedTurns('thread-1').find(({ id }) => id === 'submission-side')).toMatchObject({
      channel: 'side',
      intent: 'normal',
    })
  })

  it('cleans queued state for closed and deleted threads', () => {
    store.addProject('/repo')
    for (const threadId of ['closed', 'deleted']) {
      store.addThread({ id: threadId, projectPath: '/repo', provider: 'codex', title: threadId })
      store.enqueueQueuedTurn({ ...queued(`${threadId}-submission`), threadId })
    }

    expect(store.queuedThreadIds()).toEqual(new Set(['closed', 'deleted']))

    store.closeThread('closed')
    store.deleteThread('deleted')

    expect(store.queuedTurns('closed')).toEqual([])
    expect(store.queuedTurns('deleted')).toEqual([])
    expect(store.queuedThreadIds()).toEqual(new Set())
  })
})

describe('recovering interrupted turns', () => {
  function seedThread(target: Store, id: string, turnId = `${id}-turn`): void {
    target.addThread({ id, projectPath: '/repo', provider: 'codex', title: 'Pending' })
    target.append(id, {
      type: 'turn.started',
      turn: { id: turnId, threadId: id, status: 'running', createdAt: 1 },
    })
  }

  it('settles every process-owned lifecycle while preserving terminal state', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-interrupted-turn-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seedThread(seeded, 'thread-1', 'turn-1')
    const itemTypes = ItemTypeSchema.options
    for (const type of itemTypes) {
      seeded.append('thread-1', lifecycleItem(`active-${type}`, 'turn-1', type))
    }
    seeded.append('thread-1', lifecycleItem('terminal-item', 'turn-1', 'tool_call', 'completed'))
    seeded.append('thread-1', lifecycleItem('terminal-item', 'turn-1', 'tool_call'))
    seeded.append('thread-1', {
      type: 'approval.requested',
      request: { id: 'approval-1', kind: 'command', createdAt: 3 },
    })
    seeded.append('thread-1', userInput('input-1', 'turn-1'))
    seeded.append('thread-1', {
      type: 'approval.review.started',
      review: {
        id: 'review-1',
        turnId: 'turn-1',
        status: 'in_progress',
        description: 'Run tests',
        startedAt: 13,
      },
    })

    // A saved run of the removed Design mode no longer answers its open question
    // after a restart, so the question is settled like any other.
    seedThread(seeded, 'old-design', 'design-turn')
    seeded.setDesignRun('old-design', { phase: 'brief' })
    seeded.append('old-design', userInput('design-input', 'design-turn'))

    seedThread(seeded, 'closed-thread')
    seeded.closeThread('closed-thread')
    seeded.close()

    const restarted = new Store(file)
    try {
      expect(restarted.recoverInterruptedThreads()).toEqual(['thread-1', 'old-design'])
      const recovered = restarted.history('thread-1').map(({ event }) => event)
      expect(
        recovered
          .filter((event) => event.type === 'item.completed' && event.item.status === 'failed')
          .map((event) => (event.type === 'item.completed' ? event.item.id : '')),
      ).toEqual(itemTypes.map((type) => `active-${type}`))
      expect(recovered).toContainEqual({ type: 'approval.resolved', id: 'approval-1' })
      expect(recovered).toContainEqual({ type: 'user_input.resolved', id: 'input-1' })
      expect(recovered).toContainEqual({
        type: 'approval.review.completed',
        review: expect.objectContaining({ id: 'review-1', status: 'aborted' }),
      })
      expect(recovered).toContainEqual({
        type: 'turn.completed',
        turnId: 'turn-1',
        status: 'interrupted',
        completedAt: expect.any(Number),
      })
      expect(
        recovered.filter(
          (event) => event.type === 'item.completed' && event.item.id === 'terminal-item',
        ),
      ).toHaveLength(1)
      expect(restarted.thread('thread-1')?.unread).toBe(true)
      const designEvents = restarted.history('old-design').map(({ event }) => event)
      expect(designEvents).toContainEqual({
        type: 'turn.completed',
        turnId: 'design-turn',
        status: 'interrupted',
        completedAt: expect.any(Number),
      })
      expect(designEvents).toContainEqual({ type: 'user_input.resolved', id: 'design-input' })
      expect(designEvents.some((event) => event.type === 'thread.error')).toBe(true)
      expect(restarted.history('closed-thread')).toHaveLength(1)

      const recoveredLength = restarted.history('thread-1').length
      expect(restarted.recoverInterruptedThreads()).toEqual([])
      expect(restarted.history('thread-1')).toHaveLength(recoveredLength)
    } finally {
      restarted.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('ends an interrupted turn when its chat was last written to, not at the restart', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-interrupted-time-'))
    const file = path.join(dir, 'harness.db')
    try {
      vi.setSystemTime(10_000)
      const seeded = new Store(file)
      seeded.addProject('/repo')
      seedThread(seeded, 'thread-1', 'turn-1')
      vi.setSystemTime(11_000)
      seeded.append('thread-1', lifecycleItem('answer', 'turn-1', 'message'))
      // The answer streamed until the app quit, 9 s into the turn.
      vi.setSystemTime(19_000)
      seeded.append('thread-1', {
        type: 'item.delta',
        turnId: 'turn-1',
        itemId: 'answer',
        textDelta: 'still writing',
      })
      seeded.close()

      // The next launch comes 12 s later.
      vi.setSystemTime(31_000)
      const restarted = new Store(file)
      try {
        expect(restarted.recoverInterruptedThreads()).toEqual(['thread-1'])
        expect(restarted.history('thread-1').map(({ event }) => event)).toContainEqual({
          type: 'turn.completed',
          turnId: 'turn-1',
          status: 'interrupted',
          completedAt: 19_000,
        })
      } finally {
        restarted.close()
      }
    } finally {
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('ends an interrupted turn when the app closed, however long its command said nothing', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-interrupted-silent-'))
    const file = path.join(dir, 'harness.db')
    const began = (store: Store, id: string, at: number) => {
      vi.setSystemTime(at)
      seedThread(store, id, `${id}-turn`)
      store.append(id, lifecycleItem(`${id}-command`, `${id}-turn`, 'command'))
    }
    const endings = (store: Store, id: string) =>
      store
        .history(id)
        .flatMap(({ event }) => (event.type === 'turn.completed' ? [event.completedAt] : []))
    try {
      const first = new Store(file)
      first.recoverInterruptedThreads()
      first.addProject('/repo')
      began(first, 'works', 10_000)
      // Waited for the user all the time: nothing worked.
      began(first, 'asks', 11_000)
      first.append('asks', {
        type: 'approval.requested',
        request: { id: 'ask', kind: 'command', createdAt: 11_000 },
      })
      vi.setSystemTime(2_000_000)
      first.noteClosing()
      // Its agents took a while to end.
      vi.setSystemTime(2_003_000)
      first.close()

      vi.setSystemTime(3_000_000)
      const second = new Store(file)
      second.recoverInterruptedThreads()
      expect(endings(second, 'works')).toEqual([2_000_000])
      expect(endings(second, 'asks')).toEqual([11_000])
      // This one ends by itself, and notes nothing: the note of the one before is older.
      began(second, 'crashed', 4_000_000)
      const lost = path.join(dir, 'lost.db')
      for (const end of ['', '-wal']) copyFileSync(`${file}${end}`, `${lost}${end}`)
      second.close()

      // A history command on what the crash left closes the database too, but no app.
      vi.setSystemTime(4_500_000)
      const command = new Store(lost)
      command.historyStorage()
      command.close()

      vi.setSystemTime(5_000_000)
      const third = new Store(lost)
      third.recoverInterruptedThreads()
      const ended = endings(third, 'crashed')
      third.close()
      expect(ended).toEqual([4_000_000])
    } finally {
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('backfills active recovery state for an existing event log', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-recovery-index-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seedThread(seeded, 'thread-1')
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`DELETE FROM recovery_lifecycles; DELETE FROM recovery_errors`)
    raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('recovery_lifecycles_v3')
    raw.close()

    const restarted = new Store(file)
    try {
      expect(restarted.recoverInterruptedThreads()).toEqual(['thread-1'])
    } finally {
      restarted.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it.each([
    { status: 'started', closed: false },
    { status: 'completed', closed: false },
    { status: 'started', closed: true },
    { status: 'completed', closed: true },
  ] as const)(
    'recovers a running sub-agent on a $status launcher after its parent turn ended (closed=$closed)',
    ({ status, closed }) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-subagent-recovery-'))
      const file = path.join(dir, 'harness.db')
      const seeded = new Store(file)
      seeded.addProject('/repo')
      seedThread(seeded, 'thread-1')
      const item = {
        id: 'reviewer',
        turnId: 'thread-1-turn',
        type: 'tool_call' as const,
        status,
        text: 'Reviewer launched',
        createdAt: 2,
      }
      seeded.append('thread-1', { type: 'item.started', item: { ...item, status: 'started' } })
      if (status === 'completed') seeded.append('thread-1', { type: 'item.completed', item })
      seeded.append('thread-1', {
        type: status === 'started' ? 'item.started' : 'item.completed',
        item: { ...item, subagent: { id: 'reviewer', state: 'running', toolUses: 1 } },
      })
      seeded.append('thread-1', {
        type: status === 'started' ? 'item.started' : 'item.completed',
        item: {
          ...item,
          subagent: { id: 'reviewer', state: 'running', background: true, toolUses: 4 },
        },
      })
      for (const state of ['completed', 'failed', 'interrupted'] as const) {
        seeded.append('thread-1', {
          type: 'item.completed',
          item: {
            ...item,
            id: state,
            status: 'completed',
            subagent: { id: state, state },
          },
        })
      }
      seeded.append('thread-1', {
        type: 'turn.completed',
        turnId: item.turnId,
        status: 'completed',
      })
      if (closed) {
        seeded.append('thread-1', lifecycleItem('ordinary', item.turnId, 'message'))
        seeded.closeThread('thread-1')
      }
      const before = seeded.lastSeq('thread-1')
      seeded.close()

      // The previous index considered completed launchers terminal. Rebuild it
      // from the log on upgrade, including the latest progress snapshot.
      const raw = new DatabaseSync(file)
      raw.exec('DELETE FROM recovery_lifecycles; DELETE FROM recovery_errors')
      raw.prepare('DELETE FROM schema_migrations WHERE name = ?').run('recovery_lifecycles_v3')
      raw
        .prepare('INSERT OR IGNORE INTO schema_migrations (name) VALUES (?)')
        .run('recovery_lifecycles_v2')
      raw.close()

      const restarted = new Store(file)
      try {
        expect(restarted.recoverInterruptedThreads()).toEqual([])
        expect(restarted.history('thread-1', before).map(({ event }) => event)).toEqual([
          {
            type: 'item.completed',
            item: {
              ...item,
              ...(status === 'started' ? { text: undefined, status: 'failed' } : {}),
              subagent: { id: 'reviewer', state: 'interrupted', background: true, toolUses: 4 },
            },
          },
        ])
        const recoveredSeq = restarted.lastSeq('thread-1')
        expect(restarted.recoverInterruptedThreads()).toEqual([])
        expect(restarted.lastSeq('thread-1')).toBe(recoveredSeq)
      } finally {
        restarted.close()
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
    },
  )

  it('removes and restores active recovery state with a reversible transcript restore', () => {
    store.addProject('/repo')
    seedThread(store, 'thread-1')

    const token = store.saveRestoreUndo('thread-1', 0, 'before-turn')
    expect(store.recoverInterruptedThreads()).toEqual([])

    store.applyRestoreUndo('thread-1', token)
    expect(store.recoverInterruptedThreads()).toEqual(['thread-1'])
  })

  it('exposes a retained start when transcript restore removes its terminal event', () => {
    store.addProject('/repo')
    seedThread(store, 'thread-1')
    const startedSeq = store.lastSeq('thread-1')
    store.append('thread-1', {
      type: 'turn.completed',
      turnId: 'thread-1-turn',
      status: 'completed',
    })

    store.saveRestoreUndo('thread-1', startedSeq, 'before-completion')

    expect(store.recoverInterruptedThreads()).toEqual(['thread-1'])
  })

  it('keeps which access mode answered a request across a restart', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-mode-answer-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'main', projectPath: '/repo', provider: 'claude-code', title: 'Main' })
    seeded.append('main', {
      type: 'approval.requested',
      request: { id: 'a1', kind: 'command', command: 'npm test', createdAt: 1 },
    })
    seeded.append('main', { type: 'approval.resolved', id: 'a1', by: 'mode', mode: 'full' })
    seeded.close()

    const reopened = new Store(file)
    try {
      expect(reopened.history('main').map(({ event }) => event)).toContainEqual({
        type: 'approval.resolved',
        id: 'a1',
        by: 'mode',
        mode: 'full',
      })
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('settles a request asked again under an id that was already answered', () => {
    store.addProject('/repo')
    seedThread(store, 'thread-1')
    const approval: DomainEvent = {
      type: 'approval.requested',
      request: { id: 'item-1', kind: 'command', createdAt: 2 },
    }
    store.append('thread-1', approval)
    store.append('thread-1', { type: 'approval.resolved', id: 'item-1' })
    store.append('thread-1', userInput('input-1', 'thread-1-turn'))
    store.append('thread-1', { type: 'user_input.resolved', id: 'input-1' })
    // A retried command reuses its id for a new approval.
    store.append('thread-1', approval)
    store.append('thread-1', userInput('input-1', 'thread-1-turn'))

    expect(store.recoverInterruptedThreads()).toEqual(['thread-1'])

    const events = store.history('thread-1').map(({ event }) => event)
    expect(events.filter((event) => event.type === 'approval.resolved')).toHaveLength(2)
    expect(events.filter((event) => event.type === 'user_input.resolved')).toHaveLength(2)
    const inbox = store.inboxProjections().get('thread-1')
    expect(inbox?.approvals).toBeUndefined()
    expect(inbox?.inputs).toBeUndefined()
  })

  it('rolls back the whole recovery when one terminal event cannot be written', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-recovery-atomic-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seedThread(seeded, 'thread-1')
    seeded.append('thread-1', {
      type: 'approval.requested',
      request: { id: 'approval-1', kind: 'command', createdAt: 2 },
    })
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`CREATE TRIGGER fail_recovery BEFORE INSERT ON events
      WHEN json_extract(NEW.payload, '$.type') = 'turn.completed'
      BEGIN SELECT RAISE(ABORT, 'injected recovery failure'); END`)
    raw.close()

    const restarted = new Store(file)
    try {
      expect(() => restarted.recoverInterruptedThreads()).toThrow('injected recovery failure')
      expect(restarted.history('thread-1')).toHaveLength(2)
      expect(restarted.thread('thread-1')?.unread).toBe(false)
    } finally {
      restarted.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('filters old lifecycle history within the cold-start budget', () => {
    store.addProject('/repo')
    store.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Scale' })
    for (let index = 0; index < 5_000; index += 1) {
      const turnId = `completed-${index}`
      store.append('thread-1', {
        type: 'turn.started',
        turn: { id: turnId, threadId: 'thread-1', status: 'running', createdAt: index },
      })
      store.append('thread-1', { type: 'turn.completed', turnId, status: 'completed' })
    }
    store.append('thread-1', {
      type: 'turn.started',
      turn: { id: 'open-turn', threadId: 'thread-1', status: 'running', createdAt: 100 },
    })
    const parse = vi.spyOn(JSON, 'parse')
    const startedAt = performance.now()

    expect(store.recoverInterruptedThreads()).toEqual(['thread-1'])
    expect(performance.now() - startedAt).toBeLessThan(1_500)
    expect(parse).toHaveBeenCalledTimes(1)
    parse.mockRestore()
  })
})

describe('a database written by a newer build', () => {
  it('skips stored events this build cannot read instead of denying the log', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-forward-events-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'good', projectPath: '/repo', provider: 'codex', title: 'Good' })
    seeded.append('good', {
      type: 'turn.started',
      turn: { id: 'open-turn', threadId: 'good', status: 'running', createdAt: 1 },
    })
    seeded.addThread({ id: 'mixed', projectPath: '/repo', provider: 'codex', title: 'Mixed' })
    seeded.append('mixed', message('before the unknown rows'))
    seeded.close()

    const raw = new DatabaseSync(file)
    // An event type this build does not know, and a row that is not JSON at
    // all — both plausible once a newer build wrote to the same database.
    const badSeq = Number(
      raw
        .prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)`)
        .run('mixed', 2, '{"type":"session.compacted","summary":"nightly"}').lastInsertRowid,
    )
    raw
      .prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)`)
      .run('mixed', 3, 'not json at all')
    // An open recovery lifecycle whose stored start payload is unreadable.
    raw
      .prepare(
        `INSERT INTO recovery_lifecycles
           (thread_id, lifecycle_key, event_type, started_seq, terminal_seq, payload)
         VALUES ('good', 'turn:unreadable', 'turn.started', ?, NULL, ?)`,
      )
      .run(badSeq, '{"type":"turn.started","turn":{"bogus":true}}')
    raw.close()

    const reopened = new Store(file)
    try {
      expect(reopened.history('mixed').map(({ event }) => event)).toEqual([
        message('before the unknown rows'),
      ])
      expect(await reopened.localHistory('mixed')).toEqual([])
      // The unreadable row is skipped; the readable open turn still recovers.
      expect(reopened.recoverInterruptedThreads()).toEqual(['good'])
      // The tombstoned rows stay stored for a build that can read them.
      expect(reopened.lastSeq('mixed')).toBe(4)
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('finishes a derived-index rebuild when one stored event fails to parse', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-forward-rebuild-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    seeded.append('one', message('needle that must stay searchable'))
    seeded.append('one', {
      type: 'turn.started',
      turn: { id: 'open-turn', threadId: 'one', status: 'running', createdAt: 1 },
    })
    seeded.append('one', {
      type: 'approval.requested',
      request: { id: 'approval-1', kind: 'command', createdAt: 2 },
    })
    seeded.close()

    const raw = new DatabaseSync(file)
    // A selected event type carrying a shape this build rejects: the SQL
    // prefilter sees 'item.started', then the schema refuses the payload.
    raw
      .prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)`)
      .run('one', 3, '{broken')
    raw.prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)`).run(
      'one',
      3,
      JSON.stringify({
        type: 'item.started',
        item: {
          id: 'x',
          turnId: 'open-turn',
          type: 'hologram',
          status: 'started',
          createdAt: 3,
        },
      }),
    )
    raw.exec(`
      DELETE FROM session_search;
      DELETE FROM usage_events;
      DELETE FROM inbox_events;
      DELETE FROM user_submission_items;
      DELETE FROM turn_diff_events;
      DELETE FROM recovery_lifecycles;
      DELETE FROM recovery_errors;
      DELETE FROM schema_migrations;
    `)
    raw.close()

    const reopened = new Store(file)
    try {
      // The constructor rebuilt every derived index past the unreadable row.
      expect(reopened.searchSessions({ query: 'needle' }).results).toHaveLength(1)
      expect(reopened.inboxProjections().get('one')?.approvals).toEqual(new Set(['approval-1']))
      expect(reopened.recoverInterruptedThreads()).toEqual(['one'])
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('keeps lists and search usable when a thread row has an unknown provider', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-forward-provider-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'normal', projectPath: '/repo', provider: 'codex', title: 'Normal' })
    seeded.addThread({ id: 'alien', projectPath: '/repo', provider: 'codex', title: 'Alien' })
    seeded.append('normal', message('shared needle'))
    seeded.append('alien', message('shared needle'))
    seeded.append('alien', {
      type: 'turn.started',
      turn: { id: 'alien-turn', threadId: 'alien', status: 'running', createdAt: 1 },
    })
    seeded.close()

    const raw = new DatabaseSync(file)
    raw
      .prepare(`UPDATE threads SET provider = ? WHERE id = ?`)
      .run('provider-from-nightly', 'alien')
    raw.close()

    const reopened = new Store(file)
    try {
      expect(reopened.threads().map((thread) => thread.id)).toEqual(['normal'])
      expect(reopened.sidebarThreads().map((thread) => thread.id)).toEqual(['normal'])
      expect(reopened.thread('alien')).toBeUndefined()
      const results = reopened.searchSessions({ query: 'needle' }).results
      expect(results.map((result) => result.threadId)).toEqual(['normal'])
      expect(reopened.recoverInterruptedThreads()).toEqual([])
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('warns once about an unknown provider, however many of its rows are read', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-unknown-provider-warning-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'alien', projectPath: '/repo', provider: 'codex', title: 'Alien' })
    for (let index = 1; index <= 5; index += 1) seeded.append('alien', usage(index * 10))
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.prepare(`UPDATE threads SET provider = ? WHERE id = ?`).run('provider-warned-once', 'alien')
    // The build with that provider names it on the chat's usage rows too.
    raw
      .prepare(`UPDATE usage_events SET provider = ? WHERE thread_id = ?`)
      .run('provider-warned-once', 'alien')
    raw.close()

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const reopened = new Store(file)
    try {
      expect(reopened.usageEvents()).toEqual([])
      expect(reopened.usageEvents()).toEqual([])
      expect(reopened.threads()).toEqual([])
      const warnings = warn.mock.calls.filter(([line]) =>
        String(line).includes("unknown provider 'provider-warned-once'"),
      )
      expect(warnings).toHaveLength(1)
    } finally {
      reopened.close()
      warn.mockRestore()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('keeps usage with the provider and account that spent it after the chat moves', () => {
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    store.append('one', usage(100))
    store.moveThreadToProvider('one', {
      provider: 'claude-code',
      accountId: 'work',
      providerSessionId: 'moved-session',
    })
    store.append('one', usage(40))

    expect(
      store
        .usageEvents()
        .map(({ provider, accountId, usage }) => [provider, accountId, usage.totalTokens]),
    ).toEqual([
      ['codex', undefined, 100],
      ['claude-code', 'work', 40],
    ])
  })

  it('degrades rows a schema-divergent build could leave behind', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-forward-schema-'))
    const file = path.join(dir, 'harness.db')
    // The shape a newer build could leave: same columns, wider CHECK lists.
    const raw = new DatabaseSync(file)
    raw.exec(`
      CREATE TABLE threads (
        id           TEXT PRIMARY KEY,
        project_path TEXT NOT NULL,
        provider     TEXT NOT NULL,
        agent        TEXT,
        provider_session_id TEXT,
        title        TEXT NOT NULL,
        pinned       INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL,
        closed_at    INTEGER,
        worktree_path   TEXT,
        worktree_branch TEXT,
        lifecycle_state  TEXT NOT NULL DEFAULT 'active'
          CHECK (lifecycle_state IN ('active', 'settled', 'snoozed', 'dormant')),
        lifecycle_at     INTEGER,
        lifecycle_reason TEXT,
        wake_at          INTEGER,
        keep_active      INTEGER NOT NULL DEFAULT 0,
        woke_at          INTEGER,
        unread           INTEGER NOT NULL DEFAULT 0,
        last_active_at   INTEGER NOT NULL,
        ephemeral        INTEGER NOT NULL DEFAULT 0,
        parent_thread_id TEXT
      );
      CREATE TABLE queued_turns (
        thread_id            TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        queue_id             TEXT NOT NULL,
        client_submission_id TEXT,
        position             INTEGER NOT NULL,
        state                TEXT NOT NULL CHECK (state IN ('queued', 'dispatching')),
        intent               TEXT NOT NULL,
        payload              TEXT NOT NULL,
        created_at           INTEGER NOT NULL,
        PRIMARY KEY (thread_id, queue_id)
      );
      CREATE TABLE diff_decisions (
        thread_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        decision  TEXT NOT NULL,
        PRIMARY KEY (thread_id, target_id)
      );
    `)
    raw.close()

    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'weird', projectPath: '/repo', provider: 'codex', title: 'Weird' })
    seeded.close()

    const divergent = new DatabaseSync(file)
    divergent.prepare(`UPDATE threads SET lifecycle_state = 'dormant' WHERE id = 'weird'`).run()
    divergent
      .prepare(
        `INSERT INTO queued_turns
           (thread_id, queue_id, position, state, intent, payload, created_at)
         VALUES ('weird', 'q1', 0, 'queued', 'steer-v2', ?, 1)`,
      )
      .run(JSON.stringify({ text: 'queued prompt', attachments: [], options: {} }))
    divergent
      .prepare(
        `INSERT INTO queued_turns
           (thread_id, queue_id, position, state, intent, payload, created_at)
         VALUES ('weird', 'q2', 1, 'queued', 'normal', ?, 2)`,
      )
      .run('{"prompt":"a shape this build does not know"}')
    divergent
      .prepare(`INSERT INTO diff_decisions (thread_id, target_id, decision) VALUES (?, ?, ?)`)
      .run('weird', 'hunk:1', 'partial')
    divergent.close()

    const reopened = new Store(file)
    try {
      expect(reopened.thread('weird')?.lifecycle).toEqual({ state: 'active', keepActive: false })
      expect(reopened.sidebarThreads()[0]?.lifecycle).toEqual({
        state: 'active',
        keepActive: false,
      })
      expect(reopened.queuedTurns('weird').map((turn) => turn.intent)).toEqual(['normal'])
      // The unreadable prompt is a tombstone: never listed, never claimed,
      // still stored for a build that understands it.
      expect(reopened.claimQueuedTurn('weird', 'q2', 'normal')).toBeUndefined()
      expect(reopened.diffDecision('weird', 'hunk:1')).toBeUndefined()
      expect(reopened.diffDecisions('weird', ['hunk:1', 'hunk:missing'])).toEqual(new Map())
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('looks for side chats, and for chats without a last activity, only where some can be', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-start-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'chat', projectPath: '/repo', provider: 'codex', title: 'Chat' })
    seeded.close()
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec')
    new Store(file).close()
    const statements = exec.mock.calls.map(([sql]) => sql)
    exec.mockRestore()
    const raw = new DatabaseSync(file)
    const plan = (sql: string) =>
      raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map(({ detail }) => String(detail))
        .join()
    try {
      // Both read every chat at every start.
      expect(statements.filter((sql) => sql.startsWith('UPDATE threads'))).toEqual([])
      expect(plan('SELECT id FROM threads WHERE ephemeral = 1')).toContain('threads_ephemeral')

      // A build from before the column: its chats count from when they were made.
      raw.exec(`UPDATE threads SET created_at = 77; DROP INDEX threads_inactive;
                ALTER TABLE threads DROP COLUMN last_active_at`)
    } finally {
      raw.close()
    }
    const migrated = new Store(file)
    try {
      expect(migrated.thread('chat')?.lastActiveAt).toBe(77)
    } finally {
      migrated.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('does not keep cache writes a rolled-back recovery made', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-recovery-cache-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    for (const [id, turnId] of [
      ['first', 'turn-first'],
      ['second', 'turn-second'],
    ] as const) {
      seeded.addThread({ id, projectPath: '/repo', provider: 'codex', title: id })
      seeded.append(id, {
        type: 'turn.started',
        turn: { id: turnId, threadId: id, status: 'running', createdAt: 1 },
      })
    }
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON events
      WHEN json_extract(NEW.payload, '$.turnId') = 'turn-second'
      BEGIN SELECT RAISE(ABORT, 'injected recovery failure'); END`)
    raw.close()

    const reopened = new Store(file)
    try {
      // Warm both caches so the failure lands on populated in-memory state.
      expect(reopened.thread('first')?.unread).toBe(false)
      expect(reopened.sidebarThreads().every((thread) => !thread.unread)).toBe(true)
      expect(() => reopened.recoverInterruptedThreads()).toThrow('injected recovery failure')
      // First's recovery appended and touched, then rolled back: the caches
      // must agree with the database, not with the lost writes.
      expect(reopened.thread('first')?.unread).toBe(false)
      expect(reopened.sidebarThreads().find((thread) => thread.id === 'first')?.unread).toBe(false)
      expect(reopened.history('first')).toHaveLength(1)
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('leaves a closed thread untouched by lifecycle writes', () => {
    store.addProject('/repo')
    store.addThread({ id: 'closed', projectPath: '/repo', provider: 'codex', title: 'Closed' })
    store.touchThread('closed', true, 10)
    store.closeThread('closed')

    expect(() => store.settleThread('closed', 'manual')).toThrow('thread not found')
    expect(() => store.snoozeThread('closed', 100)).toThrow('thread not found')
    // Reading closed history marks it read: a no-op, not an error.
    expect(() => store.markThreadRead('closed')).not.toThrow()
    // An event still landing after close must not resurrect the thread.
    expect(store.touchThread('closed', false, 20)).toEqual({ state: 'active', keepActive: false })

    expect(store.thread('closed')).toMatchObject({
      lifecycle: { state: 'active', keepActive: false },
      unread: true,
      lastActiveAt: 10,
    })
    expect(store.thread('closed')?.closedAt).toBeTypeOf('number')
    expect(() => store.markThreadRead('missing')).toThrow('thread not found')
  })
})

describe('opening a database written by an older build', () => {
  /**
   * The break this guards against only ever hits people who used the app
   * before the change, so it cannot show up in development — a fresh database
   * always has every column.
   */
  it('adds columns that did not exist yet instead of failing every query', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-store-'))
    const file = path.join(dir, 'old.db')

    // Exactly the shape shipped before worktrees and pinning existed.
    const old = new DatabaseSync(file)
    old.exec(`
      CREATE TABLE projects (path TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, project_path TEXT NOT NULL, provider TEXT NOT NULL,
        agent TEXT, title TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER);
      CREATE TABLE events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL,
        at INTEGER NOT NULL, payload TEXT NOT NULL);
    `)
    old.prepare(`INSERT INTO projects VALUES (?, ?, ?)`).run('/repo', 'Old project', 1)
    old
      .prepare(`INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('t1', '/repo', 'codex', null, 'Old session', 1, null)
    old
      .prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)`)
      .run('t1', 2, JSON.stringify(message('legacy regression')))
    old.close()

    const migrated = new Store(file)
    try {
      // The old rows survive, and the new columns answer rather than throw.
      expect(migrated.project('/repo')?.name).toBe('Old project')
      expect(migrated.project('/repo')?.pinned).toBe(false)
      expect(migrated.thread('t1')?.title).toBe('Old session')
      expect(migrated.thread('t1')?.pinned).toBe(false)
      expect(migrated.thread('t1')?.worktreePath).toBeUndefined()
      expect(migrated.thread('t1')?.providerSessionId).toBeUndefined()
      expect(migrated.thread('t1')?.lifecycle).toEqual({ state: 'active', keepActive: false })

      migrated.setPinned('/repo', true)
      expect(migrated.project('/repo')?.pinned).toBe(true)
      migrated.setThreadPinned('t1', true)
      expect(migrated.thread('t1')?.pinned).toBe(true)
      migrated.setProviderSessionId('t1', 'native-session-after-migration')
      expect(migrated.thread('t1')?.providerSessionId).toBe('native-session-after-migration')
      expect(migrated.searchSessions({ query: 'legacy' }).results[0]?.threadId).toBe('t1')
    } finally {
      migrated.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('rebuilds a search migration that never reached its completion marker', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-search-migration-'))
    const file = path.join(dir, 'partial.db')
    const partial = new DatabaseSync(file)
    partial.exec(`
      CREATE TABLE projects (
        path TEXT PRIMARY KEY, name TEXT NOT NULL, pinned INTEGER NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, project_path TEXT NOT NULL, provider TEXT NOT NULL,
        agent TEXT, title TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER,
        worktree_path TEXT, worktree_branch TEXT);
      CREATE TABLE events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL,
        at INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE VIRTUAL TABLE session_search USING fts5 (
        thread_id UNINDEXED, event_seq UNINDEXED, turn_id UNINDEXED,
        created_at UNINDEXED, text);
    `)
    partial.prepare(`INSERT INTO projects VALUES (?, ?, 0, ?)`).run('/repo', 'Repo', 1)
    partial
      .prepare(`INSERT INTO threads VALUES (?, ?, ?, NULL, ?, ?, NULL, NULL, NULL)`)
      .run('t1', '/repo', 'codex', 'Thread', 1)
    partial
      .prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?), (?, ?, ?)`)
      .run(
        't1',
        1,
        JSON.stringify(message('first migration result')),
        't1',
        2,
        JSON.stringify(message('second migration result')),
      )
    partial
      .prepare(
        `INSERT INTO session_search
           (rowid, thread_id, event_seq, turn_id, created_at, text)
         VALUES (1, 't1', 1, 't1', 1, 'first migration result')`,
      )
      .run()
    partial.close()

    const migrated = new Store(file)
    try {
      expect(migrated.searchSessions({ query: 'migration' }).results).toHaveLength(2)
    } finally {
      migrated.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('design runs', () => {
  it('replaces the durable workflow payload', () => {
    store.setDesignRun('t1', { phase: 'brief', status: 'waiting' })
    expect(store.designRun('t1')).toEqual({ phase: 'brief', status: 'waiting' })

    store.setDesignRun('t1', { phase: 'brand', status: 'running' })
    expect(store.designRun('t1')).toEqual({ phase: 'brand', status: 'running' })
  })
})

describe('projects', () => {
  it('names a project after its folder when no name is given', () => {
    const project = store.addProject('/home/me/work/harness')
    expect(project.name).toBe('harness')
  })

  it('does not overwrite a name when the same project is added again', () => {
    store.addProject('/repo')
    store.renameProject('/repo', 'My thing')
    store.addProject('/repo')

    // Adding a folder twice is a normal thing to do, and it must not silently
    // undo the name the user chose.
    expect(store.project('/repo')?.name).toBe('My thing')
  })

  it('reuses unchanged project rows and invalidates them after mutations', () => {
    store.addProject('/repo', 'Repo')
    const initial = store.projects()
    expect(store.projects()).toBe(initial)
    expect(store.addProject('/repo', 'Ignored')).toEqual(initial[0])
    expect(store.projects()).toBe(initial)

    store.renameProject('/repo', 'Renamed')
    expect(store.projects()).not.toBe(initial)
    expect(store.projects()[0]?.name).toBe('Renamed')
    store.setPinned('/repo', true)
    expect(store.projects()[0]?.pinned).toBe(true)
    store.addProject('/second', 'Second')
    expect(store.projects().map((project) => project.path)).toEqual(['/repo', '/second'])
    store.removeProject('/second')
    expect(store.projects().map((project) => project.path)).toEqual(['/repo'])
  })

  it('removes a project from the sidebar without deleting its chat history', () => {
    store.addProject('/repo')
    store.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'One' })
    store.append('t1', message('hello'))
    store.addCheckpoint({ threadId: 't1', seq: 1, commit: 'abc', label: 'a turn' })

    store.removeProject('/repo')

    expect(store.project('/repo')).toBeUndefined()
    expect(store.thread('t1')).toBeDefined()
    expect(store.history('t1')).toHaveLength(1)
    expect(store.checkpoints('t1')).toHaveLength(1)

    store.addProject('/repo')
    expect(store.threads('/repo')).toHaveLength(1)
  })
})

describe('threads', () => {
  beforeEach(() => {
    store.addProject('/repo')
  })

  it('keeps the custom harness id, because the provider alone cannot start the session', () => {
    store.addThread({
      id: 't1',
      projectPath: '/repo',
      provider: 'codex',
      agent: 'codex-fork',
      title: 'One',
    })
    expect(store.thread('t1')?.agent).toBe('codex-fork')
  })

  it('leaves the agent unset for providers that are a single engine', () => {
    store.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'One' })
    expect(store.thread('t1')?.agent).toBeUndefined()
  })

  it('keeps the opaque provider session id separate from the TasteCode thread id', () => {
    store.addThread({ id: 'grok-tastecode', projectPath: '/repo', provider: 'grok', title: 'One' })

    store.setProviderSessionId('grok-tastecode', 'grok-native')

    expect(store.thread('grok-tastecode')).toMatchObject({
      id: 'grok-tastecode',
      providerSessionId: 'grok-native',
    })
    expect(() => store.setProviderSessionId('missing', 'grok-native')).toThrow('thread not found')
  })

  it('moves a chat to another provider and keeps the session it left as its own', () => {
    store.addProject('/repo')
    store.addThread({
      id: 'claude-chat',
      projectPath: '/repo',
      provider: 'claude-code',
      accountId: 'work',
      title: 'One',
    })
    store.setProviderSessionId('claude-chat', 'claude-session')
    store.saveThreadRuntimeState('claude-chat', { claude: true })
    store.saveProviderHistory('claude-code', 'claude-chat', {
      id: 'claude-session',
      title: 'One',
      workspacePath: '/repo',
      createdAt: 1,
      updatedAt: 2,
      revision: 'r1',
    })
    // The sidebar row is cached before the move, as it is in a running app.
    expect(store.sidebarThreads().find((thread) => thread.id === 'claude-chat')).toMatchObject({
      provider: 'claude-code',
      accountId: 'work',
    })

    store.moveThreadToProvider('claude-chat', {
      provider: 'acp',
      agent: 'gemini',
      providerSessionId: 'acp-gemini-session',
    })

    expect(store.thread('claude-chat')).toMatchObject({
      id: 'claude-chat',
      provider: 'acp',
      agent: 'gemini',
      providerSessionId: 'acp-gemini-session',
      title: 'One',
    })
    expect(store.thread('claude-chat')?.accountId).toBeUndefined()
    const row = store.sidebarThreads().find((thread) => thread.id === 'claude-chat')
    expect(row).toMatchObject({ provider: 'acp', agent: 'gemini' })
    expect(row?.accountId).toBeUndefined()
    expect(store.threadNeedsHandover('claude-chat')).toBe(true)
    expect(store.threadRuntimeState('claude-chat')).toBeUndefined()
    expect(store.providerHistories()).toEqual([])
    expect(store.leftProviderSessions('claude-code')).toEqual(['claude-session'])
    expect(store.leftProviderSessions('acp')).toEqual([])
    store.clearThreadHandover('claude-chat')
    expect(store.threadNeedsHandover('claude-chat')).toBe(false)

    // A chat that never reported a session of its own left the one its id names.
    store.addThread({ id: 'codex-chat', projectPath: '/repo', provider: 'codex', title: 'Two' })
    store.moveThreadToProvider('codex-chat', {
      provider: 'claude-code',
      providerSessionId: 'claude-two',
    })
    expect(store.leftProviderSessions('codex')).toEqual(['codex-chat'])
  })

  it('follows its session’s date both ways until something is done in the chat here', () => {
    const session = (updatedAt: number, id = 'session') => ({
      id,
      workspacePath: '/repo',
      title: 'One',
      createdAt: 1,
      updatedAt,
      revision: 'r1',
    })
    const active = () => [
      store.thread('external:claude-code:session')?.lastActiveAt,
      store.sidebarThreads().find((thread) => thread.id === 'external:claude-code:session')
        ?.lastActiveAt,
    ]
    const save = (updatedAt: number) =>
      store.saveProviderHistory('claude-code', 'external:claude-code:session', session(updatedAt))
    store.addProject('/repo')
    store.addProviderThread(
      'external:claude-code:session',
      'claude-code',
      session(9_000.5),
      '/repo',
    )
    save(9_000.5)
    expect(active()).toEqual([9_000.5, 9_000.5])
    // It was the file's time; the last message was before it.
    save(5_000)
    expect(active()).toEqual([5_000, 5_000])
    save(6_000)
    expect(active()).toEqual([6_000, 6_000])

    store.touchThread('external:claude-code:session', false, 8_000)
    save(7_000)
    expect(active()).toEqual([8_000, 8_000])
    save(8_500)
    expect(active()).toEqual([8_500, 8_500])
  })

  it('links a chat to the new session it went on in and leaves the one before', () => {
    store.addThread({ id: 'chat', projectPath: '/repo', provider: 'claude-code', title: 'One' })
    const session = (id: string) => ({
      id,
      workspacePath: '/repo',
      title: 'One',
      createdAt: 1,
      updatedAt: 1,
      revision: 'r1',
    })
    store.saveProviderHistory('claude-code', 'chat', session('first'))
    // Before the fix this second link threw: UNIQUE constraint failed: provider_history.thread_id.
    expect(store.linkProviderHistory('claude-code', 'chat', session('second'))).toEqual(['first'])
    expect(store.providerHistories().map((row) => [row.threadId, row.session.id])).toEqual([
      ['chat', 'second'],
    ])
    expect(store.leftProviderSessions('claude-code')).toEqual(['first'])

    // The same session under the provider's other spelling is relinked, not left.
    const resolve = (id: string) => (id.startsWith('claude-') ? id.slice(7) : id)
    store.linkProviderHistory('claude-code', 'chat', session('claude-third'))
    expect(store.linkProviderHistory('claude-code', 'chat', session('third'), resolve)).toEqual([])
    expect(store.providerHistories().map((row) => [row.threadId, row.session.id])).toEqual([
      ['chat', 'third'],
    ])
    expect(store.leftProviderSessions('claude-code').sort()).toEqual(['first', 'second'])
  })

  it('names only the imported chats that left the session their id names', () => {
    const session = (id: string) => ({
      id,
      workspacePath: '/repo',
      title: id,
      createdAt: 1,
      updatedAt: 1,
      revision: 'r1',
    })
    store.addProviderThread('external:claude-code:stayed', 'claude-code', session('stayed'))
    store.addProviderThread('external:claude-code:spelled', 'claude-code', session('spelled'))
    store.setProviderSessionId('external:claude-code:spelled', 'claude-spelled')
    store.addProviderThread('external:claude-code:moved', 'claude-code', session('moved'))
    store.setProviderSessionId('external:claude-code:moved', 'next')
    store.addThread({
      id: 'own',
      projectPath: '/repo',
      provider: 'claude-code',
      title: 'Own',
      providerSessionId: 'own-session',
    })

    const resolve = (id: string) => (id.startsWith('claude-') ? id.slice(7) : id)
    expect(store.movedProviderThreads('claude-code', resolve)).toEqual([
      store.thread('external:claude-code:moved'),
    ])
    // Without the provider's own spelling rule, the other spelling is another session.
    expect(store.movedProviderThreads('claude-code').map((thread) => thread.id)).toEqual([
      'external:claude-code:spelled',
      'external:claude-code:moved',
    ])
    expect(store.movedProviderThreads('codex')).toEqual([])
  })

  it('refuses to delete an isolated checkout before it is discarded', () => {
    store.addThread({
      id: 'isolated',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Isolated',
      worktreePath: '/trees/isolated',
      worktreeBranch: 'harness/isolated',
    })

    expect(() => store.deleteThread('isolated')).toThrow('discard the isolated session checkout')
    expect(store.thread('isolated')).toBeDefined()
  })

  it('offers an archived chat that worked in another chat’s checkout for cleanup', () => {
    const add = (id: string, worktreeBranch?: string) => {
      store.addThread({
        id,
        projectPath: '/repo',
        provider: 'codex',
        title: id,
        worktreePath: '/trees/isolated',
        ...(worktreeBranch ? { worktreeBranch } : {}),
      })
      store.closeThread(id)
    }
    add('owner', 'harness/isolated')
    add('beside')

    expect(store.historyCleanupCandidates(Date.now() + 1000)).toEqual(['beside'])
  })

  it('lists newest first', () => {
    store.addThread({
      id: 'old',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Old',
      createdAt: 1000,
    })
    store.addThread({
      id: 'new',
      projectPath: '/repo',
      provider: 'codex',
      title: 'New',
      createdAt: 2000,
    })

    expect(store.threads('/repo').map((t) => t.id)).toEqual(['new', 'old'])
  })

  it('keeps a closed session rather than discarding it', () => {
    store.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'One' })
    store.append('t1', message('hello'))

    store.closeThread('t1')

    // Ending the process is not the same as wanting the transcript gone.
    expect(store.thread('t1')?.closedAt).toBeGreaterThan(0)
    expect(store.history('t1')).toHaveLength(1)
  })

  it('separates threads by project', () => {
    store.addProject('/other')
    store.addThread({ id: 'a', projectPath: '/repo', provider: 'codex', title: 'A' })
    store.addThread({ id: 'b', projectPath: '/other', provider: 'codex', title: 'B' })

    expect(store.threads('/repo').map((t) => t.id)).toEqual(['a'])
    expect(
      store
        .threads()
        .map((t) => t.id)
        .sort(),
    ).toEqual(['a', 'b'])
  })

  it('persists inbox shelves and settings across a restart without closing the thread', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-inbox-'))
    const file = path.join(dir, 'inbox.db')
    const persistent = new Store(file)
    persistent.addProject('/persisted')
    persistent.addThread({
      id: 'persisted',
      projectPath: '/persisted',
      provider: 'codex',
      title: 'Persisted',
      createdAt: 10,
    })
    persistent.snoozeThread('persisted', 100, 20)
    persistent.updateSidebarSettings({ mode: 'classic', autoSettleDays: null })
    persistent.updateBackgroundModelPreference({
      mode: 'manual',
      target: {
        provider: 'codex',
        model: 'gpt-5.6-luna',
        effort: 'medium',
        serviceTier: 'priority',
      },
    })
    persistent.close()

    const reopened = new Store(file)
    try {
      expect(reopened.thread('persisted')?.closedAt).toBeUndefined()
      expect(reopened.thread('persisted')?.lifecycle).toEqual({
        state: 'snoozed',
        snoozedAt: 20,
        wakeAt: 100,
      })
      expect(reopened.sidebarSettings()).toEqual({ mode: 'classic', autoSettleDays: null })
      expect(reopened.backgroundModelPreference()).toEqual({
        mode: 'manual',
        target: {
          provider: 'codex',
          model: 'gpt-5.6-luna',
          effort: 'medium',
          serviceTier: 'priority',
        },
      })
      expect(reopened.dueSnoozedThreadIds(99)).toEqual([])
      expect(reopened.dueSnoozedThreadIds(100)).toEqual(['persisted'])
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('touches active and snoozed threads without losing lifecycle state', () => {
    store.addThread({ id: 'touched', projectPath: '/repo', provider: 'codex', title: 'Touched' })
    store.setThreadKeepActive('touched', true, 10)

    expect(store.touchThread('touched', true, 20)).toEqual({
      state: 'active',
      keepActive: true,
    })
    expect(store.thread('touched')).toMatchObject({ lastActiveAt: 20, unread: true })

    store.snoozeThread('touched', 100, 30)
    expect(store.touchThread('touched', false, 40)).toEqual({
      state: 'active',
      keepActive: false,
      wokeAt: 40,
    })
    expect(store.thread('touched')).toMatchObject({ lastActiveAt: 40, unread: true })
    expect(() => store.touchThread('missing', false, 50)).toThrow('thread not found')
  })

  it('brings a snoozed thread back first and unread at its time, in both lists', () => {
    store.addThread({ id: 'woken', projectPath: '/repo', provider: 'codex', title: 'Woken' })
    store.touchThread('woken', false, 10)
    store.sidebarThreads()
    store.snoozeThread('woken', 100, 20)
    expect(store.wakeSnoozedThread('woken', 99, 99)).toBeUndefined()
    store.wakeSnoozedThread('woken', 100, 100)

    const back = { lifecycle: { state: 'active', wokeAt: 100 }, unread: true, lastActiveAt: 100 }
    expect(store.thread('woken')).toMatchObject(back)
    expect(store.sidebarThreads().find((one) => one.id === 'woken')).toMatchObject(back)
  })

  it('lists compact inactive candidates with the same eligibility and order', () => {
    store.addThread({
      id: 'early',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Early',
      createdAt: 10,
    })
    store.addThread({
      id: 'late',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Late',
      createdAt: 20,
    })
    store.addThread({ id: 'kept', projectPath: '/repo', provider: 'codex', title: 'Kept' })
    store.addThread({ id: 'snoozed', projectPath: '/repo', provider: 'codex', title: 'Snoozed' })
    store.addThread({ id: 'closed', projectPath: '/repo', provider: 'codex', title: 'Closed' })
    store.touchThread('early', true, 10)
    store.setThreadKeepActive('kept', true)
    store.snoozeThread('snoozed', 100)
    store.closeThread('closed')

    expect(store.inactiveThreadCandidates(15)).toEqual([{ id: 'early', unread: true }])
    expect(store.inactiveThreadCandidates(25)).toEqual([
      { id: 'early', unread: true },
      { id: 'late', unread: false },
    ])
  })

  it('rolls back a failed lifecycle update batch and clears cached projections', () => {
    store.addThread({
      id: 'batched',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Batched',
      createdAt: 10,
    })
    store.thread('batched')
    store.sidebarThreads()

    expect(() =>
      store.batchLifecycleUpdates(() => {
        store.settleInactiveThread('batched', 10, 20)
        throw new Error('stop lifecycle batch')
      }),
    ).toThrow('stop lifecycle batch')

    expect(store.thread('batched')?.lifecycle).toMatchObject({ state: 'active' })
    expect(
      store.sidebarThreads().find((thread) => thread.id === 'batched')?.lifecycle,
    ).toMatchObject({
      state: 'active',
    })
  })

  it('finds the next real lifecycle deadline without scanning thread rows', () => {
    store.updateSidebarSettings({ autoSettleDays: 3 })
    store.addThread({
      id: 'active-deadline',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Active',
      createdAt: 1_000,
    })
    store.addThread({
      id: 'snoozed-deadline',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Snoozed',
      createdAt: 2_000,
    })
    store.snoozeThread('snoozed-deadline', 50_000, 3_000)

    expect(store.nextLifecycleRefreshAt()).toBe(50_000)
    store.activateThread('snoozed-deadline', 4_000)
    expect(store.nextLifecycleRefreshAt()).toBe(1_000 + 3 * 24 * 60 * 60 * 1_000)
    store.setThreadKeepActive('active-deadline', true, 5_000)
    store.setThreadKeepActive('snoozed-deadline', true, 5_000)
    expect(store.nextLifecycleRefreshAt()).toBeUndefined()
  })

  it('starts new profiles with the classic sidebar and three-day settling', () => {
    expect(store.sidebarSettings()).toEqual({ mode: 'classic', autoSettleDays: 3 })
    expect(store.backgroundModelPreference()).toEqual({ mode: 'automatic' })
  })

  it('retains immutable settings snapshots until an update replaces them', () => {
    const sidebar = store.sidebarSettings()
    expect(store.sidebarSettings()).toBe(sidebar)
    const updatedSidebar = store.updateSidebarSettings({ mode: 'inbox' })
    expect(updatedSidebar).not.toBe(sidebar)
    expect(store.sidebarSettings()).toBe(updatedSidebar)
    expect(Object.isFrozen(updatedSidebar)).toBe(true)

    const automatic = store.backgroundModelPreference()
    expect(store.backgroundModelPreference()).toBe(automatic)
    const manual = store.updateBackgroundModelPreference({
      mode: 'manual',
      target: { provider: 'codex', model: 'gpt-5.6-luna', effort: 'medium' },
    })
    expect(manual).not.toBe(automatic)
    expect(store.backgroundModelPreference()).toBe(manual)
    expect(Object.isFrozen(manual)).toBe(true)
    expect(manual.mode === 'manual' && Object.isFrozen(manual.target)).toBe(true)
  })

  it('keeps further accounts’ own context settings across a restart and forgets a cleared one', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-account-context-'))
    const file = path.join(dir, 'context.db')
    const persistent = new Store(file)
    expect(persistent.accountContextSettings()).toEqual([])
    persistent.updateAccountContextSettings({
      provider: 'claude-code',
      accountId: 'work-1a2b3c',
      settings: { compactAt: 60 },
    })
    const saved = persistent.updateAccountContextSettings({
      provider: 'codex',
      accountId: 'side-4d5e6f',
      settings: { compactAt: 'off' },
    })
    expect(Object.isFrozen(saved)).toBe(true)
    expect(persistent.accountContextSettings()).toBe(saved)
    persistent.close()

    const reopened = new Store(file)
    try {
      expect(reopened.accountContextSettings()).toEqual([
        { provider: 'claude-code', accountId: 'work-1a2b3c', settings: { compactAt: 60 } },
        { provider: 'codex', accountId: 'side-4d5e6f', settings: { compactAt: 'off' } },
      ])
      expect(
        reopened.updateAccountContextSettings({
          provider: 'claude-code',
          accountId: 'work-1a2b3c',
          settings: {},
        }),
      ).toEqual([{ provider: 'codex', accountId: 'side-4d5e6f', settings: { compactAt: 'off' } }])
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('keeps provider context settings across a restart and forgets a cleared provider', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-context-'))
    const file = path.join(dir, 'context.db')
    const persistent = new Store(file)
    expect(persistent.providerContextSettings()).toEqual({})
    persistent.updateProviderContextSettings('claude-code', { window: 1_000_000, compactAt: 'off' })
    const saved = persistent.updateProviderContextSettings('grok', { compactAt: 70 })
    expect(Object.isFrozen(saved)).toBe(true)
    expect(persistent.providerContextSettings()).toBe(saved)
    persistent.close()

    const reopened = new Store(file)
    try {
      expect(reopened.providerContextSettings()).toEqual({
        'claude-code': { window: 1_000_000, compactAt: 'off' },
        grok: { compactAt: 70 },
      })
      expect(reopened.updateProviderContextSettings('grok', {})).toEqual({
        'claude-code': { window: 1_000_000, compactAt: 'off' },
      })
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it("keeps further accounts' own runtimes across a restart and forgets a reset one", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-account-runtime-'))
    const file = path.join(dir, 'runtime.db')
    const persistent = new Store(file)
    expect(persistent.accountRuntimeSettings()).toEqual([])
    persistent.updateAccountRuntimeSetting('claude-code', 'work-1a2b3c', 'sdk')
    persistent.updateAccountRuntimeSetting('claude-code', 'work-1a2b3c', 'cli')
    const saved = persistent.updateAccountRuntimeSetting('claude-code', 'side-4d5e6f', 'cli')
    expect(Object.isFrozen(saved)).toBe(true)
    expect(persistent.accountRuntimeSettings()).toBe(saved)
    persistent.close()

    const reopened = new Store(file)
    try {
      expect(reopened.accountRuntimeSettings()).toEqual([
        { provider: 'claude-code', accountId: 'work-1a2b3c', runtime: 'cli' },
        { provider: 'claude-code', accountId: 'side-4d5e6f', runtime: 'cli' },
      ])
      expect(reopened.updateAccountRuntimeSetting('claude-code', 'work-1a2b3c', null)).toEqual([
        { provider: 'claude-code', accountId: 'side-4d5e6f', runtime: 'cli' },
      ])
      expect(reopened.providerRuntimeSettings()).toEqual({})
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the chosen provider runtimes across a restart and forgets a reset one', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-runtime-'))
    const file = path.join(dir, 'runtime.db')
    const persistent = new Store(file)
    expect(persistent.providerRuntimeSettings()).toEqual({})
    const saved = persistent.updateProviderRuntimeSettings('claude-code', 'cli')
    expect(Object.isFrozen(saved)).toBe(true)
    expect(persistent.providerRuntimeSettings()).toBe(saved)
    persistent.close()

    const reopened = new Store(file)
    try {
      expect(reopened.providerRuntimeSettings()).toEqual({ 'claude-code': 'cli' })
      expect(reopened.updateProviderRuntimeSettings('claude-code', null)).toEqual({})
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('persists provider executable paths and removes a reset path', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-executable-'))
    const file = path.join(dir, 'settings.db')
    const persistent = new Store(file)
    persistent.updateProviderExecutablePath('codex', '/chosen path/codex')
    persistent.close()
    const reopened = new Store(file)
    try {
      expect(reopened.providerExecutablePaths()).toEqual({ codex: '/chosen path/codex' })
      expect(reopened.updateProviderExecutablePath('codex', '')).toEqual({})
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('falls back to engine defaults when stored context settings are unreadable', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-context-'))
    const file = path.join(dir, 'context.db')
    new Store(file).close()
    const db = new DatabaseSync(file)
    db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?)`).run(
      'provider-context',
      JSON.stringify({ codex: { compactAt: 4 } }),
    )
    db.close()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const reopened = new Store(file)
    try {
      expect(reopened.providerContextSettings()).toEqual({})
      expect(warn).toHaveBeenCalledOnce()
    } finally {
      reopened.close()
      warn.mockRestore()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('events', () => {
  beforeEach(() => {
    store.addProject('/repo')
    store.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'One' })
  })

  it('replays a thread in the order it happened', () => {
    store.append('t1', message('one'))
    store.append('t1', message('two'))
    store.append('t1', message('three'))

    const texts = store.history('t1').map((entry) => {
      const event = entry.event
      return event.type === 'item.completed' ? event.item.text : undefined
    })
    expect(texts).toEqual(['one', 'two', 'three'])
  })

  it('uses replay snapshots only at valid history boundaries', () => {
    const snapshot = [{ seq: 1, event: message('cached') }]
    store.append('t1', message('one'))
    expect(store.saveReplaySnapshot('t1', 1, snapshot)).toBe(JSON.stringify(snapshot))

    expect(store.replaySnapshotBase('t1')).toEqual({ seq: 1, entries: snapshot })
    expect(store.tailReplaySnapshotForResponse('t1')?.entries).toBe(snapshot)

    store.addCheckpoint({ threadId: 't1', seq: 1, commit: 'abc', label: 'One' })
    store.append('t1', message('two'))
    expect(store.tailReplaySnapshotForResponse('t1')).toBeUndefined()
    expect(store.replaySnapshotBase('t1')).toEqual({ seq: 1, entries: snapshot })
    const token = store.saveRestoreUndo('t1', 1, 'def')
    expect(store.replaySnapshotBase('t1')).toBeUndefined()

    store.saveReplaySnapshot('t1', 1, snapshot)
    store.applyRestoreUndo('t1', token)
    expect(store.replaySnapshotBase('t1')).toBeUndefined()
  })

  it('marks cursors that saw events a restore removed', () => {
    const kept = store.append('t1', message('one'))
    store.append('t1', message('two'))
    const removed = store.append('t1', message('three'))
    store.saveRestoreUndo('t1', kept, 'before-two')
    const next = store.append('t1', message('after restore'))

    expect(store.historyRewrittenAfter('t1', removed)).toBe(true)
    expect(store.historyRewrittenAfter('t1', kept)).toBe(false)
    expect(store.historyRewrittenAfter('t1', next)).toBe(false)
    expect(store.historyRewrittenAfter('t1', Number.MAX_SAFE_INTEGER)).toBe(false)
  })

  it('keeps cursors that saw an earlier restore marked after a later one', () => {
    const first = store.append('t1', message('one'))
    const stale = store.append('t1', message('two'))
    store.saveRestoreUndo('t1', first, 'before-two')
    const second = store.append('t1', message('three'))
    store.append('t1', message('four'))
    store.saveRestoreUndo('t1', second, 'before-four')

    expect(store.historyRewrittenAfter('t1', stale)).toBe(true)
  })

  it('keeps a cached replay for its own sequence after newer events land', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-replay-at-'))
    const file = path.join(dir, 'replay.db')
    try {
      const seeded = new Store(file)
      seeded.addProject('/repo', 'Repo')
      seeded.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'T' })
      const seq = seeded.append('t1', message('one'))
      const snapshot = [{ seq, event: message('cached') }]
      seeded.saveReplaySnapshot('t1', seq, snapshot)
      seeded.append('t1', message('two'))

      // Still the same replay object: no reread or parse of the saved row.
      expect(seeded.tailReplaySnapshotForResponse('t1')).toBeUndefined()
      expect(seeded.replaySnapshotBase('t1')?.entries).toBe(snapshot)
      expect(replayAt(seeded, 't1', seq)).toBe(snapshot)
      expect(replayAt(seeded, 't1', seq + 1)).toBeUndefined()
      seeded.close()

      const reopened = new Store(file)
      expect(replayAt(reopened, 't1', seq)).toEqual(snapshot)
      expect(reopened.tailReplaySnapshotForResponse('t1')).toBeUndefined()
      reopened.saveRestoreUndo('t1', seq, 'commit')
      expect(replayAt(reopened, 't1', seq)).toBeUndefined()
      reopened.close()
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('keeps a replay over the cache budget alone while it is read', () => {
    vi.useFakeTimers()
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-replay-oversized-'))
    const file = path.join(dir, 'replay.db')
    const seeded = new Store(file)
    try {
      seeded.addProject('/repo', 'Repo')
      seeded.addThread({ id: 'big', projectPath: '/repo', provider: 'codex', title: 'Big' })
      seeded.addThread({ id: 'small', projectPath: '/repo', provider: 'codex', title: 'Small' })
      const smallSeq = seeded.append('small', message('small'))
      const small = [{ seq: smallSeq, event: message('small') }]
      seeded.saveReplaySnapshot('small', smallSeq, small)
      const seq = seeded.append('big', message('one'))
      // Over the 16 M character budget, under twice it.
      const long = message('long')
      if (long.type !== 'item.completed') throw new Error('unexpected event')
      const big = [
        { seq, event: { ...long, item: { ...long.item, text: 'x'.repeat(17 * 1024 * 1024) } } },
      ]
      seeded.saveReplaySnapshot('big', seq, big)

      // The same parsed replay for every page: no reread of its saved row.
      expect(replayAt(seeded, 'big', seq)).toBe(big)
      seeded.append('big', message('two'))
      expect(replayAt(seeded, 'big', seq)).toBe(big)
      expect(replayAt(seeded, 'big', seq + 1)).toBeUndefined()
      // It is kept alone: the small replay now comes from its saved row.
      const smallAgain = replayAt(seeded, 'small', smallSeq)
      expect(smallAgain).toEqual(small)
      expect(smallAgain).not.toBe(small)
      // Keeping another replay evicted it; the saved row still serves it, equal.
      const reread = replayAt(seeded, 'big', seq)
      expect(reread).toEqual(big)
      expect(reread).not.toBe(big)

      // Unread for the idle time, it goes; read before that, it stays.
      vi.advanceTimersByTime(30_000)
      expect(replayAt(seeded, 'big', seq)).toBe(reread)
      vi.advanceTimersByTime(130_000)
      const afterIdle = replayAt(seeded, 'big', seq)
      expect(afterIdle).toEqual(big)
      expect(afterIdle).not.toBe(reread)
    } finally {
      seeded.close()
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('writes a replay snapshot after the read that built it, and drops one that no longer holds', () => {
    vi.useFakeTimers()
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-replay-later-'))
    const file = path.join(dir, 'replay.db')
    const saved = () => {
      const raw = new DatabaseSync(file)
      try {
        return raw
          .prepare('SELECT thread_id, seq FROM thread_replay_snapshots ORDER BY rowid')
          .all()
          .map((row) => ({ ...row }))
      } finally {
        raw.close()
      }
    }
    try {
      const seeded = new Store(file)
      seeded.addProject('/repo', 'Repo')
      seeded.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'T' })
      seeded.addThread({ id: 't2', projectPath: '/repo', provider: 'codex', title: 'T' })
      const seq = seeded.append('t1', message('one'))
      const snapshot = [{ seq, event: message('cached') }]
      expect(seeded.saveReplaySnapshot('t1', seq, snapshot)).toBe(JSON.stringify(snapshot))

      // The reply is served from memory; the row is written once the reply is out.
      expect(saved()).toEqual([])
      expect(seeded.tailReplaySnapshotForResponse('t1')?.entries).toBe(snapshot)
      vi.advanceTimersByTime(250)
      expect(saved()).toEqual([{ thread_id: 't1', seq }])

      // A replay that a change made obsolete before its write is never written.
      const other = seeded.append('t2', message('two'))
      seeded.saveReplaySnapshot('t2', other, [{ seq: other, event: message('obsolete') }])
      seeded.closeThread('t2')
      vi.advanceTimersByTime(1000)
      expect(saved()).toEqual([{ thread_id: 't1', seq }])

      // Closing the store writes what is still waiting.
      const next = seeded.append('t1', message('two'))
      seeded.saveReplaySnapshot('t1', next, [{ seq: next, event: message('newer') }])
      seeded.close()
      expect(saved()).toEqual([{ thread_id: 't1', seq: next }])
    } finally {
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('writes replays at once past the budget for unwritten ones, and all of them on close', () => {
    vi.useFakeTimers()
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-replay-budget-'))
    const file = path.join(dir, 'replay.db')
    const saved = () => {
      const raw = new DatabaseSync(file)
      try {
        return (
          raw
            .prepare('SELECT thread_id FROM thread_replay_snapshots ORDER BY rowid')
            .all() as Array<{
            thread_id: string
          }>
        ).map(({ thread_id }) => thread_id)
      } finally {
        raw.close()
      }
    }
    try {
      const seeded = new Store(file)
      seeded.addProject('/repo', 'Repo')
      const read = (threadId: string) => {
        const seq = seeded.append(threadId, message(`thread-${threadId}`))
        seeded.saveReplaySnapshot(threadId, seq, [{ seq, event: message(`replay-${threadId}`) }])
      }
      for (let index = 0; index < 20; index += 1) {
        seeded.addThread({ id: `c${index}`, projectPath: '/repo', provider: 'codex', title: 'C' })
        read(`c${index}`)
      }
      const chats = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, index) => `c${from + index}`)
      // Sixteen cold reads wait for the timer. The seventeenth is past the budget: it is
      // written at once, after the sixteen waiting before it.
      expect(saved()).toEqual(chats(0, 16))
      // Reading a waiting chat again replaces its replay; it takes no second place.
      read('c17')
      read('c17')
      expect(saved()).toEqual(chats(0, 16))

      vi.advanceTimersByTime(250)
      expect(saved()).toEqual([...chats(0, 16), 'c18'])
      // Closing writes every replay still waiting.
      seeded.close()
      expect(saved()).toEqual([...chats(0, 16), 'c18', 'c19', 'c17'])
    } finally {
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('drops replay snapshots saved before chronological replay once, keeping raw history', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-replay-chronological-'))
    const file = path.join(dir, 'replay.db')
    try {
      const seeded = new Store(file)
      seeded.addProject('/repo', 'Repo')
      seeded.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'T' })
      const seq = seeded.append('t1', message('kept'))
      seeded.saveReplaySnapshot('t1', seq, [{ seq, event: message('stale order') }])
      seeded.close()
      const raw = new DatabaseSync(file)
      raw
        .prepare('DELETE FROM schema_migrations WHERE name = ?')
        .run('chronological_replay_snapshots_v1')
      raw.close()

      const migrated = new Store(file)
      expect(migrated.replaySnapshotBase('t1')).toBeUndefined()
      expect(migrated.history('t1')).toHaveLength(1)
      migrated.saveReplaySnapshot('t1', seq, [{ seq, event: message('kept') }])
      migrated.close()
      const reopened = new Store(file)
      expect(reopened.replaySnapshotBase('t1')?.seq).toBe(seq)
      reopened.close()
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it.each([
    ["kept each turn's token counts", 'token_count_replay_snapshots_v1'],
    ['joined a compaction told twice', 'joined_waits_replay_snapshots_v1'],
  ])('drops replay snapshots saved before replays %s, once', (_what, version) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-replay-version-'))
    const file = path.join(dir, 'replay.db')
    try {
      const seeded = new Store(file)
      seeded.addProject('/repo', 'Repo')
      seeded.addThread({ id: 't1', projectPath: '/repo', provider: 'claude-code', title: 'T' })
      const seq = seeded.append('t1', message('kept'))
      seeded.saveReplaySnapshot('t1', seq, [{ seq, event: message('without counts') }])
      seeded.close()
      const raw = new DatabaseSync(file)
      raw.prepare('DELETE FROM schema_migrations WHERE name = ?').run(version)
      raw.close()

      const migrated = new Store(file)
      expect(migrated.replaySnapshotBase('t1')).toBeUndefined()
      expect(migrated.history('t1')).toHaveLength(1)
      migrated.saveReplaySnapshot('t1', seq, [{ seq, event: message('kept') }])
      migrated.close()
      const reopened = new Store(file)
      expect(reopened.replaySnapshotBase('t1')?.seq).toBe(seq)
      reopened.close()
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('drops the saved replay of a closed thread and keeps only recent replays on disk', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-replay-bound-'))
    const file = path.join(dir, 'replay.db')
    const seeded = new Store(file)
    const save = (threadId: string) => {
      const seq = seeded.append(threadId, message(`thread-${threadId}`))
      seeded.saveReplaySnapshot(threadId, seq, [{ seq, event: message(`snapshot-${threadId}`) }])
    }
    seeded.addProject('/repo', 'Repo')
    for (let index = 0; index <= 65; index += 1) {
      seeded.addThread({ id: `r${index}`, projectPath: '/repo', provider: 'codex', title: 'R' })
      save(`r${index}`)
    }
    seeded.closeThread('r65')
    expect(seeded.replaySnapshotBase('r65')).toBeUndefined()
    save('r0')
    seeded.close()

    const raw = new DatabaseSync(file)
    const saved = raw
      .prepare(`SELECT thread_id FROM thread_replay_snapshots ORDER BY rowid`)
      .all() as Array<{ thread_id: string }>
    raw.close()
    try {
      expect(saved).toHaveLength(64)
      expect(saved.at(-1)?.thread_id).toBe('r0')
      expect(saved.map(({ thread_id }) => thread_id)).not.toContain('r1')
      expect(saved.map(({ thread_id }) => thread_id)).not.toContain('r65')
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('bounds parsed replay snapshots and retains the most recently used threads', () => {
    const snapshots = new Map<string, Array<{ seq: number; event: DomainEvent }>>()
    for (let index = 1; index <= 64; index += 1) {
      const threadId = `t${index}`
      if (index > 1) {
        store.addThread({
          id: threadId,
          projectPath: '/repo',
          provider: 'codex',
          title: `Thread ${index}`,
        })
      }
      const seq = store.append(threadId, message(`thread-${index}`))
      const snapshot = [{ seq, event: message(`snapshot-${index}`) }]
      snapshots.set(threadId, snapshot)
      store.saveReplaySnapshot(threadId, seq, snapshot)
    }

    // Reading t1 makes it newer than t2 before the next snapshot arrives.
    expect(store.tailReplaySnapshotForResponse('t1')?.entries).toBe(snapshots.get('t1'))
    store.addThread({
      id: 't65',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Thread 65',
    })
    const newestSeq = store.append('t65', message('thread-65'))
    const newest = [{ seq: newestSeq, event: message('snapshot-65') }]
    store.saveReplaySnapshot('t65', newestSeq, newest)

    expect(store.tailReplaySnapshotForResponse('t1')?.entries).toBe(snapshots.get('t1'))
    expect(store.tailReplaySnapshotForResponse('t65')?.entries).toBe(newest)
    const restored = store.tailReplaySnapshotForResponse('t2')
    expect(restored?.entries).toEqual(snapshots.get('t2'))
    expect(restored?.entries).not.toBe(snapshots.get('t2'))
    expect(restored?.serializedEntries).toBe(JSON.stringify(snapshots.get('t2')))
    expect(store.tailReplaySnapshotForResponse('t2')).toEqual({ entries: restored?.entries })
  })

  it('returns only what happened after a sequence number', () => {
    store.append('t1', message('one'))
    const seq = store.append('t1', message('two'))
    store.append('t1', message('three'))

    // A client that fell behind asks for the tail; the same call serves both.
    const tail = store.history('t1', seq)
    expect(tail).toHaveLength(1)
    const event = tail[0]?.event
    expect(event?.type === 'item.completed' ? event.item.text : undefined).toBe('three')
  })

  it('indexes user submission ids and keeps restore exact', () => {
    store.append('t1', message('assistant'))
    store.append('t1', userMessage('submission-1'))

    expect(store.hasUserSubmission('t1', 'i-assistant')).toBe(false)
    expect(store.hasUserSubmission('t1', 'submission-1')).toBe(true)

    const token = store.saveRestoreUndo('t1', 0, 'before-submission')
    expect(store.hasUserSubmission('t1', 'submission-1')).toBe(false)
    store.applyRestoreUndo('t1', token)
    expect(store.hasUserSubmission('t1', 'submission-1')).toBe(true)
  })

  it('indexes the latest turn diff and keeps restore exact', () => {
    const firstSeq = store.append('t1', {
      type: 'diff.updated',
      turnId: 'turn-1',
      diff: 'first patch',
    })
    store.addCheckpoint({ threadId: 't1', seq: firstSeq, commit: 'abc', label: 'Before the rest' })
    store.append('t1', { type: 'diff.updated', turnId: 'turn-1', diff: 'final patch' })
    store.append('t1', { type: 'diff.updated', turnId: 'turn-2', diff: 'other patch' })

    expect(store.turnDiff('t1', 'turn-1')).toBe('final patch')
    expect(store.turnDiff('t1', 'turn-2')).toBe('other patch')
    expect(store.turnDiff('t1', 'missing')).toBeUndefined()

    const token = store.saveRestoreUndo('t1', firstSeq, 'before-final-patch')
    expect(store.turnDiff('t1', 'turn-1')).toBe('first patch')
    expect(store.turnDiff('t1', 'turn-2')).toBeUndefined()

    store.applyRestoreUndo('t1', token)
    expect(store.turnDiff('t1', 'turn-1')).toBe('final patch')
    expect(store.turnDiff('t1', 'turn-2')).toBe('other patch')
  })

  it('backfills user submission ids for an existing event log', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-submission-index-'))
    const file = path.join(dir, 'submissions.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    seeded.append('one', userMessage('submission-1'))
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`DELETE FROM user_submission_items`)
    raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('user_submission_items_v1')
    raw.close()

    const reopened = new Store(file)
    try {
      expect(reopened.hasUserSubmission('one', 'submission-1')).toBe(true)
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('backfills turn diffs for an existing event log', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-turn-diff-index-'))
    const file = path.join(dir, 'turn-diffs.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    seeded.append('one', { type: 'diff.updated', turnId: 'turn-1', diff: 'persisted patch' })
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`DELETE FROM turn_diff_events`)
    raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('turn_diff_events_v1')
    raw.close()

    const reopened = new Store(file)
    try {
      expect(reopened.turnDiff('one', 'turn-1')).toBe('persisted patch')
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('rebuilds every missing derived index together from one existing event log', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-derived-indexes-'))
    const file = path.join(dir, 'derived.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    seeded.append('one', userMessage('submission-1'))
    seeded.append('one', message('searchable needle'))
    seeded.append('one', usage(7))
    seeded.append('one', { type: 'diff.updated', turnId: 'turn-1', diff: 'persisted patch' })
    seeded.append('one', {
      type: 'turn.started',
      turn: { id: 'open-turn', threadId: 'one', status: 'running', createdAt: 1 },
    })
    seeded.append('one', {
      type: 'approval.requested',
      request: { id: 'approval-1', kind: 'command', createdAt: 2 },
    })
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`
      DELETE FROM session_search;
      DELETE FROM usage_events;
      DELETE FROM inbox_events;
      DELETE FROM user_submission_items;
      DELETE FROM turn_diff_events;
      DELETE FROM recovery_lifecycles;
      DELETE FROM recovery_errors;
      DELETE FROM schema_migrations;
    `)
    raw.close()

    const reopened = new Store(file)
    try {
      expect(reopened.searchSessions({ query: 'needle' }).results).toHaveLength(1)
      expect(reopened.usageSummary('one', 0).session.totalTokens).toBe(7)
      expect(reopened.inboxProjections().get('one')?.approvals).toEqual(new Set(['approval-1']))
      expect(reopened.hasUserSubmission('one', 'submission-1')).toBe(true)
      expect(reopened.turnDiff('one', 'turn-1')).toBe('persisted patch')
      expect(reopened.recoverInterruptedThreads()).toEqual(['one'])
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('persists a cross-thread event window with ordered sequence numbers', () => {
    store.addThread({ id: 't2', projectPath: '/repo', provider: 'codex', title: 'Two' })
    const sequences = store
      .appendBatchWithSerializedEvents([
        { threadId: 't1', event: message('one') },
        { threadId: 't2', event: message('two') },
      ])
      .map(({ seq }) => seq)

    expect(sequences).toHaveLength(2)
    expect(sequences[1]).toBe((sequences[0] ?? 0) + 1)
    expect(store.history('t1').map(({ event }) => event)).toEqual([message('one')])
    expect(store.history('t2').map(({ event }) => event)).toEqual([message('two')])
  })

  it('never hands one thread another thread events', () => {
    store.addThread({ id: 't2', projectPath: '/repo', provider: 'codex', title: 'Two' })
    store.append('t1', message('mine'))
    store.append('t2', message('theirs'))

    expect(store.history('t1')).toHaveLength(1)
    expect(store.history('t2')).toHaveLength(1)
  })

  it('builds exact inbox projections for every thread in bulk', () => {
    store.addThread({ id: 't2', projectPath: '/repo', provider: 'codex', title: 'Two' })
    store.addThread({ id: 't3', projectPath: '/repo', provider: 'codex', title: 'Three' })
    store.append('t1', message('irrelevant transcript text'))
    store.append('t1', {
      type: 'approval.requested',
      request: { id: 'approval-1', kind: 'command', createdAt: 1 },
    })
    store.append('t1', { type: 'approval.resolved', id: 'approval-1' })
    store.append('t1', userInput('input-1', 'turn-1'))
    store.append('t1', { type: 'thread.error', threadId: 't1', message: 'failed' })
    store.append('t1', { type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    store.append('t3', { type: 'turn.completed', turnId: 'turn-3', status: 'completed' })
    store.append('t3', { type: 'thread.error', threadId: 't3', message: 'failed last' })
    store.append('t3', {
      type: 'approval.requested',
      request: { id: 'approval-3', kind: 'command', createdAt: 3 },
    })

    const projections = store.inboxProjections()

    expect(projections.size).toBe(2)
    expect(projections.get('t1')).toEqual({
      inputs: new Set(['input-1']),
      last: 'idle',
    })
    expect(projections.get('t2')).toBeUndefined()
    expect(projections.get('t3')).toEqual({
      approvals: new Set(['approval-3']),
      last: 'failed',
    })
  })

  it('stores only current non-default inbox state after a long history', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-inbox-current-'))
    const file = path.join(dir, 'inbox.db')
    try {
      const indexed = new Store(file)
      try {
        indexed.addProject('/repo')
        indexed.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
        for (let index = 0; index < 100; index += 1) {
          indexed.append('one', {
            type: 'turn.completed',
            turnId: `turn-${index}`,
            status: 'completed',
          })
        }
        indexed.append('one', { type: 'thread.error', threadId: 'one', message: 'old failure' })
        indexed.append('one', {
          type: 'turn.completed',
          turnId: 'recovered',
          status: 'completed',
        })
        const approval = {
          type: 'approval.requested' as const,
          request: { id: 'approval-1', kind: 'command' as const, createdAt: 1 },
        }
        indexed.append('one', approval)
        indexed.append('one', approval)
        indexed.append('one', userInput('input-1', 'turn-input'))
        indexed.append('one', { type: 'user_input.resolved', id: 'input-1' })
        indexed.append('one', { type: 'thread.error', threadId: 'one', message: 'current failure' })

        expect(indexed.inboxProjections().get('one')).toEqual({
          approvals: new Set(['approval-1']),
          last: 'failed',
        })
      } finally {
        indexed.close()
      }

      const raw = new DatabaseSync(file)
      try {
        const row = raw.prepare(`SELECT COUNT(*) AS count FROM inbox_events`).get() as {
          count: number | bigint
        }
        expect(Number(row.count)).toBe(2)
      } finally {
        raw.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('backfills the compact inbox index for an existing event log', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-inbox-index-'))
    const file = path.join(dir, 'inbox.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    seeded.append('one', message('irrelevant history'))
    seeded.append('one', { type: 'thread.error', threadId: 'one', message: 'failed' })
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`DELETE FROM inbox_events`)
    raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('inbox_events_v2')
    raw.close()

    const reopened = new Store(file)
    try {
      expect(reopened.inboxProjections().get('one')?.last).toBe('failed')
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('removes and restores indexed inbox state with a reversible transcript restore', () => {
    store.append('t1', {
      type: 'turn.completed',
      turnId: 'turn-1',
      status: 'completed',
    })
    const keepSeq = store.append('t1', {
      type: 'approval.requested',
      request: { id: 'approval-1', kind: 'command', createdAt: 1 },
    })
    store.append('t1', { type: 'approval.resolved', id: 'approval-1' })
    store.append('t1', { type: 'thread.error', threadId: 't1', message: 'temporary failure' })
    expect(store.inboxProjections().get('t1')).toEqual({ last: 'failed' })

    const token = store.saveRestoreUndo('t1', keepSeq, 'before-failure')
    expect(store.inboxProjections().get('t1')).toEqual({
      approvals: new Set(['approval-1']),
      last: 'idle',
    })

    store.applyRestoreUndo('t1', token)
    expect(store.inboxProjections().get('t1')).toEqual({ last: 'failed' })
  })

  it('reports zero for a thread that has produced nothing', () => {
    expect(store.lastSeq('t1')).toBe(0)
  })

  it('survives an event carrying text that would break naive escaping', () => {
    const nasty = 'quote " backslash \\ newline \n null-ish \\u0000 emoji 🙂'
    store.append('t1', message(nasty))

    const event = store.history('t1')[0]?.event
    expect(event?.type === 'item.completed' ? event.item.text : undefined).toBe(nasty)
  })
})

describe('cross-session search', () => {
  beforeEach(() => {
    store.addProject('/repo', 'TasteCode')
    store.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'Search work' })
  })

  it('indexes messages and useful tool output but not reasoning', () => {
    store.append('t1', message('Find the regression'))
    store.append('t1', {
      type: 'item.completed',
      item: {
        id: 'command',
        turnId: 't2',
        type: 'command',
        status: 'completed',
        command: 'pnpm test',
        text: 'regression suite passed',
        createdAt: 2,
      },
    })
    store.append('t1', {
      type: 'item.completed',
      item: {
        id: 'reasoning',
        turnId: 't3',
        type: 'reasoning',
        status: 'completed',
        text: 'private-thought-marker',
        createdAt: 3,
      },
    })

    expect(store.searchSessions({ query: 'regression' }).results).toHaveLength(2)
    expect(store.searchSessions({ query: 'pnpm' }).results[0]?.turnId).toBe('t2')
    expect(store.searchSessions({ query: 'private-thought-marker' }).results).toEqual([])
  })

  it('identifies otherwise indistinguishable content results without exposing their source', () => {
    const duplicate = message('opaque collision marker')
    store.append('t1', duplicate)
    store.append('t1', duplicate)

    const results = store.searchSessions({ query: 'opaque collision' }).results
    const resultIds = results.map((result) => result.resultId)

    expect(results).toHaveLength(2)
    expect(new Set(resultIds).size).toBe(2)
    for (const resultId of resultIds) {
      expect(resultId).toMatch(/^sr1_[A-Za-z0-9_-]{22}$/)
      expect(resultId!.length).toBeLessThanOrEqual(256)
    }
  })

  it('keeps result identity stable across queries, pagination, and title changes', () => {
    for (let index = 0; index < 3; index += 1) {
      store.append('t1', message(`stableidentity shared result-${index}`))
    }

    const first = store.searchSessions({ query: 'stableidentity', limit: 2 })
    const second = store.searchSessions({
      query: 'stableidentity',
      cursor: first.nextCursor!,
      limit: 2,
    })
    const original = [...first.results, ...second.results]
    store.renameThread('t1', 'Renamed after the first search')
    const repeated = store.searchSessions({ query: 'stableidentity' }).results
    const identityBySnippet = new Map(
      original.map((result) => [result.snippet.map((part) => part.text).join(''), result.resultId]),
    )

    expect(original.map((result) => result.resultId)).not.toContain(undefined)
    expect(new Set(original.map((result) => result.resultId)).size).toBe(3)
    expect(
      repeated.map((result) => [result.snippet.map((part) => part.text).join(''), result.resultId]),
    ).toEqual(
      expect.arrayContaining(
        [...identityBySnippet].map(([snippet, resultId]) => [snippet, resultId]),
      ),
    )
    expect(
      repeated.every((result) => result.threadTitle === 'Renamed after the first search'),
    ).toBe(true)
  })

  it('preserves result identity across process restarts and index rebuilds', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-search-identity-'))
    const file = path.join(dir, 'identity.db')
    const seeded = new Store(file)
    seeded.addProject('/private/repository', 'Private')
    seeded.addThread({
      id: 'private-thread',
      projectPath: '/private/repository',
      provider: 'codex',
      title: 'Private title',
    })
    seeded.append('private-thread', message('persistent opaque identity'))
    const before = seeded.searchSessions({ query: 'persistent' }).results[0]?.resultId
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('session_search_v2')
    raw.close()

    const rebuilt = new Store(file)
    try {
      const after = rebuilt.searchSessions({ query: 'identity' }).results[0]?.resultId
      expect(before).toBeDefined()
      expect(after).toBe(before)
    } finally {
      rebuilt.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('indexes the start and end of long tool output and shrinks rows from older builds', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-search-bound-'))
    const file = path.join(dir, 'bound.db')
    const output = [
      'openingmarker',
      'filler '.repeat(4_000),
      'middlemarker',
      'filler '.repeat(4_000),
      'closingmarker',
    ].join('\n')
    const command = (id: string): DomainEvent => ({
      type: 'item.completed',
      item: {
        id,
        turnId: 'turn-1',
        type: 'command',
        status: 'completed',
        command: 'pnpm test',
        text: output,
        createdAt: 1,
      },
    })
    const seeded = new Store(file)
    seeded.addProject('/repo', 'Repo')
    seeded.addThread({ id: 't-long', projectPath: '/repo', provider: 'codex', title: 'Long' })
    seeded.append('t-long', command('fresh'))
    seeded.append('t-long', message(`longmessage ${'words '.repeat(4_000)} messageend`))
    expect(seeded.searchSessions({ query: 'openingmarker' }).results).toHaveLength(1)
    expect(seeded.searchSessions({ query: 'closingmarker' }).results).toHaveLength(1)
    expect(seeded.searchSessions({ query: 'middlemarker' }).results).toEqual([])
    expect(seeded.searchSessions({ query: 'messageend' }).results).toHaveLength(1)
    seeded.close()

    const raw = new DatabaseSync(file)
    const legacySeq = Number(
      raw
        .prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, ?, ?)`)
        .run('t-long', 1, JSON.stringify(command('legacy'))).lastInsertRowid,
    )
    raw
      .prepare(
        `INSERT INTO session_search (rowid, thread_id, event_seq, turn_id, created_at, text)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(legacySeq, 't-long', legacySeq, 'turn-1', 1, `pnpm test\n${output}`)
    raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('session_search_v2')
    raw.close()

    const rebuilt = new Store(file)
    try {
      expect(rebuilt.searchSessions({ query: 'middlemarker' }).results).toEqual([])
      expect(rebuilt.searchSessions({ query: 'closingmarker' }).results).toHaveLength(2)
      const check = new DatabaseSync(file)
      const longest = check
        .prepare(`SELECT MAX(length(text)) AS length FROM session_search WHERE text LIKE 'pnpm%'`)
        .get() as { length: number }
      check.close()
      expect(longest.length).toBeLessThan(17 * 1024)
    } finally {
      rebuilt.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('ranks exact words ahead of prefixes and ignores punctuation-only queries', () => {
    store.append('t1', message('testing the performance budget'))
    store.append('t1', message('test the performance budget'))

    const matches = store.searchSessions({ query: 'test perf' }).results
    expect(matches).toHaveLength(2)
    expect(matches[0]?.snippet.map((part) => part.text).join('')).toContain('test the')
    expect(store.searchSessions({ query: '---' }).results).toEqual([])
  })

  it('filters and paginates without repeating results', () => {
    store.addProject('/other', 'Other')
    store.addThread({
      id: 't2',
      projectPath: '/other',
      provider: 'claude-code',
      title: 'Other work',
    })
    store.append('t1', message('shared marker'))
    store.append('t2', message('shared marker'))

    expect(store.searchSessions({ query: 'shared', provider: 'codex' }).results[0]?.threadId).toBe(
      't1',
    )
    expect(
      store.searchSessions({ query: 'shared', projectPath: '/other' }).results[0]?.threadId,
    ).toBe('t2')

    const first = store.searchSessions({ query: 'shared', limit: 1 })
    expect(first.nextCursor).not.toBeNull()
    const second = store.searchSessions({ query: 'shared', limit: 1, cursor: first.nextCursor! })
    expect(second.results[0]?.threadId).not.toBe(first.results[0]?.threadId)
    expect(second.nextCursor).toBeNull()
  })

  it('keeps the original ranked snapshot when matching rows arrive between pages', () => {
    for (let index = 0; index < 20; index += 1) {
      store.append('t1', message(`pagefreeze old-${index}`))
    }
    const first = store.searchSessions({ query: 'pagefreeze', limit: 5 })

    for (let index = 0; index < 100; index += 1) {
      store.append(
        't1',
        message(`pagefreeze newly inserted result with different document length ${index}`),
      )
    }
    const second = store.searchSessions({
      query: 'pagefreeze',
      limit: 5,
      cursor: first.nextCursor!,
    })
    const snippetText = (result: SessionSearchResult): string =>
      result.snippet.map((part) => part.text).join('')

    expect(first.results.map(snippetText)).toEqual([
      'pagefreeze old-19',
      'pagefreeze old-18',
      'pagefreeze old-17',
      'pagefreeze old-16',
      'pagefreeze old-15',
    ])
    expect(second.results.map(snippetText)).toEqual([
      'pagefreeze old-14',
      'pagefreeze old-13',
      'pagefreeze old-12',
      'pagefreeze old-11',
      'pagefreeze old-10',
    ])
  })

  it('reuses unchanged rankings and refreshes them after a searchable event', () => {
    for (let index = 0; index < 3; index += 1) {
      store.append('t1', message(`rankingcache old-${index}`))
    }

    const first = store.searchSessions({ query: 'rankingcache', limit: 1 })
    const repeated = store.searchSessions({ query: 'rankingcache', limit: 1 })
    expect(repeated.nextCursor).toBe(first.nextCursor)

    store.append('t1', message('rankingcache newest'))
    const fresh = store.searchSessions({ query: 'rankingcache', limit: 1 })
    expect(fresh.nextCursor).not.toBe(first.nextCursor)
    expect(fresh.results[0]?.snippet.map((part) => part.text).join('')).toBe('rankingcache newest')

    const originalSecondPage = store.searchSessions({
      query: 'rankingcache',
      cursor: first.nextCursor!,
      limit: 1,
    })
    expect(originalSecondPage.results[0]?.snippet.map((part) => part.text).join('')).toBe(
      'rankingcache old-1',
    )
  })

  it('keeps a cached ranking when a new searchable row cannot match it', () => {
    for (let index = 0; index < 3; index += 1) {
      store.append('t1', message(`stablecache result-${index}`))
    }

    const first = store.searchSessions({ query: 'stablecache', limit: 1 })
    store.append('t1', message('unrelated searchable text'))
    const repeated = store.searchSessions({ query: 'stablecache', limit: 1 })

    expect(repeated).toEqual(first)
  })

  it('keeps filtered rankings when matching rows land outside their project or provider', () => {
    store.addProject('/other', 'Other')
    store.addThread({
      id: 'outside-project',
      projectPath: '/other',
      provider: 'codex',
      title: 'Other',
    })
    store.addThread({
      id: 'outside-provider',
      projectPath: '/repo',
      provider: 'grok',
      title: 'Grok',
    })
    for (let index = 0; index < 3; index += 1) {
      store.append('t1', message(`filteredcache result-${index}`))
    }

    const options = {
      query: 'filteredcache',
      projectPath: '/repo',
      provider: 'codex' as const,
      limit: 1,
    }
    const first = store.searchSessions(options)

    store.append('outside-project', message('filteredcache outside project'))
    expect(store.searchSessions(options)).toEqual(first)

    store.append('outside-provider', message('filteredcache outside provider'))
    expect(store.searchSessions(options)).toEqual(first)

    store.append('t1', message('filteredcache included newest'))
    const fresh = store.searchSessions(options)
    expect(fresh.nextCursor).not.toBe(first.nextCursor)
    expect(fresh.results[0]?.snippet.map((part) => part.text).join('')).toBe(
      'filteredcache included newest',
    )
  })

  it('invalidates a cached ranking when ASCII punctuation separates a matching token', () => {
    store.append('t1', message('bar old result'))
    const first = store.searchSessions({ query: 'bar', limit: 1 })

    store.append('t1', message('foo_bar newest result'))
    const fresh = store.searchSessions({ query: 'bar', limit: 1 })

    expect(fresh.nextCursor).not.toBe(first.nextCursor)
    expect(
      store.searchSessions({ query: 'bar' }).results.some((result) =>
        result.snippet
          .map((part) => part.text)
          .join('')
          .includes('foo_bar'),
      ),
    ).toBe(true)
  })

  it('traverses more than 100 unchanged pages without gaps or repeats', () => {
    for (let index = 0; index < 205; index += 1) {
      store.append('t1', message(`longpagination result-${index}`))
    }

    const seen = new Set<string>()
    let cursor: string | undefined
    let pages = 0
    do {
      const page = store.searchSessions({
        query: 'longpagination',
        limit: 2,
        ...(cursor ? { cursor } : {}),
      })
      for (const result of page.results) {
        const text = result.snippet.map((part) => part.text).join('')
        expect(seen.has(text)).toBe(false)
        seen.add(text)
      }
      if (page.nextCursor) {
        const continuation = z
          .object({ position: z.number() })
          .parse(JSON.parse(Buffer.from(page.nextCursor, 'base64url').toString('utf8')))
        expect(continuation.position).toBeGreaterThan(pages * 2)
      }
      cursor = page.nextCursor ?? undefined
      pages += 1
    } while (cursor)

    expect(pages).toBe(103)
    expect(seen.size).toBe(205)
  })

  it('paginates row IDs above the uint32 range without truncating them', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-search-wide-rowid-'))
    const file = path.join(dir, 'wide-rowid.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'Search' })
    seeded.append('t1', message('sequence seed'))
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = 'events'`).run(0xffff_ffff)
    raw.close()

    const reopened = new Store(file)
    try {
      for (let index = 0; index < 102; index += 1) {
        reopened.append('t1', message(`wide row marker ${String(index).padStart(3, '0')}`))
      }

      const first = reopened.searchSessions({ query: 'wide row marker', limit: 1 })
      const second = reopened.searchSessions({
        query: 'wide row marker',
        limit: 1,
        cursor: first.nextCursor!,
      })

      expect(first.nextCursor).not.toBeNull()
      expect(second.nextCursor).not.toBeNull()
      expect(
        [first.results[0], second.results[0]].map((result) =>
          result?.snippet.map((part) => part.text).join(''),
        ),
      ).toEqual(['wide row marker 101', 'wide row marker 100'])
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('binds continuation cursors to the original query and filters', () => {
    store.append('t1', message('filtered snapshot first'))
    store.append('t1', message('filtered snapshot second'))
    const first = store.searchSessions({ query: 'filtered', projectPath: '/repo', limit: 1 })

    expect(
      store.searchSessions({
        query: 'filtered',
        projectPath: '/repo',
        cursor: first.nextCursor!,
        limit: 1,
      }).results,
    ).toHaveLength(1)
    expect(() =>
      store.searchSessions({
        query: 'different',
        projectPath: '/repo',
        cursor: first.nextCursor!,
        limit: 1,
      }),
    ).toThrow('does not match')
    expect(() =>
      store.searchSessions({ query: 'filtered', cursor: first.nextCursor!, limit: 1 }),
    ).toThrow('does not match')
  })

  it('expires abandoned search snapshots', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-08-11T10:00:00Z'))
      store.append('t1', message('expiring snapshot first'))
      store.append('t1', message('expiring snapshot second'))
      const first = store.searchSessions({ query: 'expiring', limit: 1 })

      vi.advanceTimersByTime(5 * 60 * 1_000 + 1)

      expect(() =>
        store.searchSessions({ query: 'expiring', cursor: first.nextCursor!, limit: 1 }),
      ).toThrow('expired')
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds abandoned search snapshots and retains recently used cursors', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-08-11T10:00:00Z'))
      const cursors: string[] = []
      for (let index = 0; index < 8; index += 1) {
        store.append('t1', message(`cacheterm${index} first`))
        store.append('t1', message(`cacheterm${index} second`))
        const page = store.searchSessions({ query: `cacheterm${index}`, limit: 1 })
        expect(page.nextCursor).not.toBeNull()
        cursors.push(page.nextCursor!)
      }

      // Touch the oldest snapshot while the clock is fixed. Recency must not
      // depend on timestamp sort stability when several searches share a tick.
      expect(
        store.searchSessions({ query: 'cacheterm0', cursor: cursors[0], limit: 1 }).results,
      ).toHaveLength(1)

      store.append('t1', message('cacheterm8 first'))
      store.append('t1', message('cacheterm8 second'))
      expect(store.searchSessions({ query: 'cacheterm8', limit: 1 }).nextCursor).not.toBeNull()

      expect(() =>
        store.searchSessions({ query: 'cacheterm1', cursor: cursors[1], limit: 1 }),
      ).toThrow('expired')
      expect(
        store.searchSessions({ query: 'cacheterm0', cursor: cursors[0], limit: 1 }).results,
      ).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clamps internal page sizes and treats malformed cursors as a fresh search', () => {
    for (let index = 0; index < 101; index += 1) {
      store.append('t1', message(`bounded result ${index}`))
    }

    expect(store.searchSessions({ query: 'bounded', limit: 1_000 }).results).toHaveLength(100)
    expect(store.searchSessions({ query: 'bounded', limit: 0 }).results).toHaveLength(1)
    const fresh = store.searchSessions({ query: 'bounded', limit: 1 })
    const malformed = store.searchSessions({ query: 'bounded', limit: 1, cursor: 'not-json' })
    expect(malformed.results).toEqual(fresh.results)
  })

  it('rolls back the event when indexing the same row fails', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-search-atomic-'))
    const file = path.join(dir, 'atomic.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'One' })
    seeded.close()

    const raw = new DatabaseSync(file)
    raw
      .prepare(
        `INSERT INTO session_search
           (rowid, thread_id, event_seq, turn_id, created_at, text)
         VALUES (1, 't1', 1, 't1', 1, 'collision')`,
      )
      .run()
    raw.close()

    const reopened = new Store(file)
    try {
      expect(() => reopened.append('t1', message('atomic result'))).toThrow()
      expect(reopened.history('t1')).toEqual([])
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('keeps rollback, undo and deletion consistent with the index', () => {
    const keepSeq = store.append('t1', message('keep this result'))
    store.append('t1', message('temporary marker'))

    const undo = store.saveRestoreUndo('t1', keepSeq, 'snapshot')
    expect(store.searchSessions({ query: 'temporary' }).results).toEqual([])
    store.applyRestoreUndo('t1', undo)
    expect(store.searchSessions({ query: 'temporary' }).results).toHaveLength(1)

    store.deleteThread('t1')
    expect(store.searchSessions({ query: 'temporary' }).results).toEqual([])
  })

  it('returns structured plain-text highlights without adding HTML', () => {
    const dangerous = '<img src=x onerror=alert(1)> regression'
    store.append('t1', message(dangerous))

    const snippet = store.searchSessions({ query: 'regression' }).results[0]!.snippet
    expect(snippet.map((part) => part.text).join('')).toContain(dangerous)
    expect(snippet).toContainEqual({ text: 'regression', highlighted: true })
    expect(snippet.map((part) => part.text).join('')).not.toContain('<mark>')
  })

  it('highlights prefix and diacritic-insensitive search matches', () => {
    store.append('t1', message('Résumé performance report'))

    const snippet = store.searchSessions({ query: 'resume perf' }).results[0]!.snippet

    expect(snippet.filter((part) => part.highlighted).map((part) => part.text)).toEqual([
      'Résumé',
      'performance',
    ])
  })
})

describe('diff review decisions', () => {
  beforeEach(() => {
    store.addProject('/repo')
    store.addThread({ id: 't1', projectPath: '/repo', provider: 'codex', title: 'Review' })
  })

  it('persists the latest decision and removes it with the thread', () => {
    store.setDiffDecision('t1', 'hunk:one', 'accept')
    expect(store.diffDecision('t1', 'hunk:one')).toBe('accept')

    store.setDiffDecision('t1', 'hunk:one', 'reject')
    expect(store.diffDecision('t1', 'hunk:one')).toBe('reject')

    store.deleteThread('t1')
    expect(store.diffDecision('t1', 'hunk:one')).toBeUndefined()
  })

  it('rejects invalid persisted decisions', () => {
    expect(() => store.setDiffDecision('t1', 'hunk:one', 'invalid')).toThrow()
  })
})

describe('usage totals', () => {
  it('carries the last context reading from before a page when later usage has none', () => {
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'acp', title: 'One' })
    const reading = store.append('one', {
      type: 'usage.updated',
      usage: { ...usage(40_000).usage, contextWindow: 200_000 },
    } as DomainEvent)
    store.append('one', usage(12))
    const page = store.append('one', usage(13))

    const carry = store.historyCarryBefore('one', page + 1)
    expect(carry.usage?.event).toMatchObject({ usage: { totalTokens: 13 } })
    expect(carry.contextUsage?.seq).toBe(reading)
  })

  it('carries the context reading when it is the latest usage before a page', () => {
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'acp', title: 'One' })
    store.append('one', usage(12))
    const reading = store.append('one', {
      type: 'usage.updated',
      usage: { ...usage(40_000).usage, contextWindow: 200_000 },
    } as DomainEvent)

    const carry = store.historyCarryBefore('one', reading + 1)
    expect(carry.usage?.seq).toBe(reading)
    // The page's own usage may have no window; the reading must still reach it.
    expect(carry.contextUsage?.seq).toBe(reading)
  })

  it('turns cumulative Codex updates into session and daily increments', () => {
    vi.useFakeTimers()
    try {
      store.addProject('/repo')
      store.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
      store.addThread({ id: 'two', projectPath: '/repo', provider: 'codex', title: 'Two' })
      vi.setSystemTime(new Date('2026-07-30T23:50:00'))
      store.append('one', usage(100, undefined, true))
      vi.setSystemTime(new Date('2026-07-31T00:10:00'))
      store.append('one', usage(140, undefined, true))
      store.append('two', usage(50, undefined, true))

      expect(store.usageSummary('one', new Date('2026-07-31T00:00:00').getTime())).toEqual({
        session: expect.objectContaining({ totalTokens: 140 }),
        today: expect.objectContaining({ totalTokens: 90 }),
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a running cost across a running total that reports none', () => {
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'acp', title: 'One' })
    store.append('one', usage(0, 0.1, true))
    // ACP's context-only update: a running total without a cost.
    store.append('one', usage(0, undefined, true))
    store.append('one', usage(0, 0.15, true))

    const summary = store.usageSummary('one', 0)
    expect(summary.session.costUsd).toBeCloseTo(0.15, 8)
    expect(summary.today.costUsd).toBeCloseTo(0.15, 8)
  })

  it('counts no context reading and seeds the day from the last cumulative update', () => {
    vi.useFakeTimers()
    try {
      store.addProject('/repo')
      store.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
      const reading = (tokens: number): DomainEvent => ({
        type: 'usage.updated',
        usage: {
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: tokens,
          contextWindow: 258_400,
        },
      })
      // Codex reports its running total, then what the context holds.
      vi.setSystemTime(new Date('2026-07-30T23:50:00'))
      store.append('one', usage(100, undefined, true))
      store.append('one', reading(60))
      vi.setSystemTime(new Date('2026-07-31T00:10:00'))
      store.append('one', usage(140, undefined, true))
      store.append('one', reading(80))

      expect(store.usageSummary('one', new Date('2026-07-31T00:00:00').getTime())).toEqual({
        session: expect.objectContaining({ totalTokens: 140 }),
        today: expect.objectContaining({ totalTokens: 40 }),
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('adds per-turn Claude usage and provider-reported cost', () => {
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'claude-code', title: 'One' })
    store.addThread({ id: 'two', projectPath: '/repo', provider: 'claude-code', title: 'Two' })
    store.append('one', usage(10, 0.02))
    store.append('one', usage(20, 0.03))
    store.append('two', usage(40, 0.04))

    expect(store.usageSummary('one', 0)).toEqual({
      session: expect.objectContaining({ totalTokens: 30, costUsd: 0.05 }),
      today: expect.objectContaining({ totalTokens: 70, costUsd: 0.09 }),
    })
  })

  it('backfills the usage index for an existing event log', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-usage-index-'))
    const file = path.join(dir, 'usage.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    seeded.append('one', usage(75))
    seeded.close()

    const raw = new DatabaseSync(file)
    raw.exec(`DELETE FROM usage_events`)
    raw.prepare(`DELETE FROM schema_migrations WHERE name = ?`).run('usage_events_v1')
    raw.close()

    const reopened = new Store(file)
    try {
      expect(reopened.usageSummary('one', 0).session.totalTokens).toBe(75)
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('removes and restores indexed usage with a reversible transcript restore', () => {
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    store.append('one', usage(90))

    const token = store.saveRestoreUndo('one', 0, 'before-usage')
    expect(store.usageSummary('one', 0).session.totalTokens).toBe(0)

    store.applyRestoreUndo('one', token)
    expect(store.usageSummary('one', 0).session.totalTokens).toBe(90)
  })
})

describe('usage totals across providers', () => {
  it("counts every provider in today's total, not only the selected thread's", () => {
    // The bug this pins: the day total was provider-scoped by accident, so a
    // Codex+Claude user saw only one side of their day.
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    store.addThread({ id: 'two', projectPath: '/repo', provider: 'claude-code', title: 'Two' })
    store.append('one', usage(100))
    store.append('two', usage(40))

    const summary = store.usageSummary('one', 0)
    expect(summary.session).toEqual(expect.objectContaining({ totalTokens: 100 }))
    expect(summary.today).toEqual(expect.objectContaining({ totalTokens: 140 }))
  })
})

describe('usage totals in a release build', () => {
  afterEach(() => takeEdition({}))

  it("leaves a provider the build does not offer out of today's total", () => {
    takeEdition({ HARNESS_EDITION: 'release' })
    store.addProject('/repo')
    store.addThread({ id: 'one', projectPath: '/repo', provider: 'codex', title: 'One' })
    store.addThread({ id: 'two', projectPath: '/repo', provider: 'opencode', title: 'Two' })
    store.append('one', usage(100))
    store.append('two', usage(40))

    expect(store.usageSummary('one', 0, providerOffered).today).toEqual(
      expect.objectContaining({ totalTokens: 100 }),
    )
    // An old chat on that provider stays readable with its own total.
    const hidden = store.usageSummary('two', 0, providerOffered)
    expect(hidden.session).toEqual(expect.objectContaining({ totalTokens: 40 }))
    expect(hidden.today).toEqual(expect.objectContaining({ totalTokens: 100 }))
  })
})

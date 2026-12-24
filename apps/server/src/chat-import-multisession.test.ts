import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  ChatImportJob,
  DomainEvent,
  ProviderHistorySession,
  ProviderHistorySource,
} from '@harness/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ChatImportService, type ChatImportReader } from './chat-import.js'
import { ProviderHistory } from './provider-history.js'
import { Store } from './store.js'

let root: string
let store: Store
let history: ProviderHistory
let services: ChatImportService[]

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'chat-import-s084-'))
  store = new Store(':memory:')
  services = []
})

afterEach(async () => {
  for (const service of services) service.close()
  await history?.close()
  store.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function makeFolder(name: string): string {
  const dir = path.join(root, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

function makeSession(id: string, workspacePath: string, title = id): ProviderHistorySession {
  return { id, workspacePath, title, createdAt: 1000, updatedAt: 2000, revision: '1' }
}

function makeTranscript(
  id: string,
  provider: 'codex' | 'claude-code',
  pairs: Array<[string, string]>,
): DomainEvent[] {
  const events: DomainEvent[] = [
    {
      type: 'thread.started',
      thread: { id, provider, workspacePath: root, createdAt: 1000 },
    },
  ]
  pairs.forEach(([q, a], index) => {
    const turnId = `${id}-turn-${index}`
    events.push(
      {
        type: 'turn.started',
        turn: { id: turnId, threadId: id, status: 'running', createdAt: 1000 + index * 10 },
      },
      {
        type: 'item.completed',
        item: {
          id: `${turnId}-u`,
          turnId,
          type: 'message',
          role: 'user',
          status: 'completed',
          text: q,
          createdAt: 1000 + index * 10,
        },
      },
      {
        type: 'item.completed',
        item: {
          id: `${turnId}-a`,
          turnId,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          text: a,
          createdAt: 1001 + index * 10,
        },
      },
      { type: 'turn.completed', turnId, status: 'completed' },
    )
  })
  return events
}

describe('S084: multi-session imported chats copy the full transcript and deduplicate partial sessions', () => {
  it('copies the full transcript, suppresses both pre- and post-switch sessions, and ignores partial session imported state', async () => {
    const project = makeFolder('app')
    const codexOld = makeSession('codex-old', project, 'Old codex half')
    const claudeNew = makeSession('claude-new', project, 'New claude half')

    const codexSource: ProviderHistorySource = {
      list: async () => [codexOld],
      read: async (s) => makeTranscript(s.id, 'codex', [['Q1 to Codex', 'A1']]),
    }
    const claudeSource: ProviderHistorySource = {
      list: async () => [claudeNew],
      read: async (s) => makeTranscript(s.id, 'claude-code', [['Q3 to Claude', 'A3']]),
    }

    history = new ProviderHistory(
      store,
      [
        { provider: 'codex', history: codexSource },
        { provider: 'claude-code', history: claudeSource },
      ],
      { isBusy: () => false, changed: () => undefined, log: () => undefined },
    )
    await history.refresh()

    // Even if the partial post-switch Claude session was already adopted into Syntax, the full
    // multi-session T3 chat must still be offered as not yet imported.
    store.addProject(project)
    history.adopt('claude-code', claudeNew, project)

    const reader: ChatImportReader = {
      id: 't3-code',
      name: 'T3 Code',
      present: () => true,
      list: async () => [
        {
          id: 'thread-switched',
          workspacePath: project,
          title: 'Checkout rewrite',
          createdAt: 1000,
          updatedAt: 3000,
          revision: '3',
          provider: 'claude-code',
          mergedSessions: [
            { provider: 'codex', sessionId: 'codex-old' },
            { provider: 'claude-code', sessionId: 'claude-new' },
          ],
        },
      ],
      read: async (chat) =>
        makeTranscript(chat.id, 'claude-code', [
          ['Q1 to Codex', 'A1'],
          ['Q2 to Codex', 'A2'],
          ['Q3 to Claude', 'A3'],
        ]),
    }

    let finished!: (job: ChatImportJob) => void
    const done = new Promise<ChatImportJob>((resolve) => {
      finished = resolve
    })
    const service = new ChatImportService({
      store,
      history: async () => history,
      providerNames: new Map([
        ['codex', 'Codex'],
        ['claude-code', 'Claude Code'],
      ]),
      readers: [reader],
      changed: () => undefined,
      progress: (job) => {
        if (job.state === 'finished') finished(job)
      },
      log: () => undefined,
    })
    services.push(service)

    const scan = await service.scan()
    // Both underlying provider sessions are suppressed; only the unified T3 chat is listed.
    expect(scan.chats).toHaveLength(1)
    expect(scan.chats[0]).toMatchObject({
      id: 't3-code:thread-switched',
      title: 'Checkout rewrite',
      provider: 'claude-code',
      continuation: 'copy',
      imported: false,
      alsoIn: ['codex', 'claude-code'],
    })

    service.start(['t3-code:thread-switched'])
    const job = await done
    expect(job).toMatchObject({ state: 'finished', imported: 1, failed: 0 })

    const texts = store
      .history(job.thread!)
      .flatMap(({ event }) =>
        event.type === 'item.completed' && event.item.type === 'message' ? [event.item.text] : [],
      )
    expect(texts).toEqual(['Q1 to Codex', 'A1', 'Q2 to Codex', 'A2', 'Q3 to Claude', 'A3'])
  })

  it('keeps the one-session resume path when a chat has only a single nativeSession', async () => {
    const project = makeFolder('single')
    const codexOnly = makeSession('codex-single', project, 'Single session')

    history = new ProviderHistory(
      store,
      [
        {
          provider: 'codex',
          history: {
            list: async () => [codexOnly],
            read: async (s) => makeTranscript(s.id, 'codex', [['Only Q', 'Only A']]),
          },
        },
      ],
      { isBusy: () => false, changed: () => undefined, log: () => undefined },
    )
    await history.refresh()

    const reader: ChatImportReader = {
      id: 't3-code',
      name: 'T3 Code',
      present: () => true,
      list: async () => [
        {
          id: 'thread-single',
          workspacePath: project,
          title: 'Single in T3',
          createdAt: 1000,
          updatedAt: 2000,
          revision: '1',
          provider: 'codex',
          nativeSession: 'codex-single',
        },
      ],
      read: async () => {
        throw new Error('reader.read should not be called for a single-session resume')
      },
    }

    let finished!: (job: ChatImportJob) => void
    const done = new Promise<ChatImportJob>((resolve) => {
      finished = resolve
    })
    const service = new ChatImportService({
      store,
      history: async () => history,
      providerNames: new Map([['codex', 'Codex']]),
      readers: [reader],
      changed: () => undefined,
      progress: (job) => {
        if (job.state === 'finished') finished(job)
      },
      log: () => undefined,
    })
    services.push(service)

    const scan = await service.scan()
    expect(scan.chats).toHaveLength(1)
    expect(scan.chats[0]).toMatchObject({
      id: 't3-code:thread-single',
      continuation: 'session',
      alsoIn: ['codex'],
    })

    service.start(['t3-code:thread-single'])
    const job = await done
    expect(job).toMatchObject({ state: 'finished', imported: 1, failed: 0 })
    expect(store.thread('external:codex:codex-single')).toMatchObject({
      providerSessionId: 'codex-single',
      title: 'Single in T3',
    })
  })
})

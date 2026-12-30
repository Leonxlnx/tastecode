import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  ChatImportJob,
  DomainEvent,
  ProviderHistorySession,
  ProviderHistorySource,
} from '@harness/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexHistorySource } from '@harness/adapter-codex'
import { createOpenCodeHistorySource } from '@harness/adapter-opencode/history'
import { ChatImportService, importedThreadId, type ChatImportReader } from './chat-import.js'
import { createT3CodeReader } from './chat-import-t3.js'
import { ProjectFolders, ProviderHistory, savedFolder } from './provider-history.js'
import { Store } from './store.js'

/** The file whose copy fails, as one another program has locked does. */
const copying = vi.hoisted(() => ({ fails: undefined as string | undefined }))
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  return {
    ...actual,
    copyFile: async (from: string, to: string, mode?: number) => {
      if (to === copying.fails)
        throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' })
      return actual.copyFile(from, to, mode)
    },
  }
})

let root: string
let store: Store
let history: ProviderHistory
let services: ChatImportService[]

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'chat-import-'))
  store = new Store(':memory:')
  services = []
})
afterEach(async () => {
  for (const service of services) service.close()
  await history?.close()
  store.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function folder(name: string): string {
  const created = path.join(root, name)
  mkdirSync(created, { recursive: true })
  return created
}

/** OpenCode keeps its session, so an imported chat resumes it rather than carrying a copy. */
function openCodeChatReader(options: { root?: string } = {}): ChatImportReader {
  const source = createOpenCodeHistorySource(options)
  return {
    id: 'opencode',
    name: 'OpenCode',
    provider: 'opencode',
    present: () => source.present(),
    list: async () =>
      (await source.list()).map((session) => ({
        ...session,
        provider: 'opencode',
        resumes: true,
      })),
    read: (chat) => source.read(chat),
  }
}

/** The temporary folder is inside the home folder on Windows and outside it on macOS. */
function homeLabel(folderPath: string): string {
  const relative = path.relative(os.homedir(), folderPath)
  return relative.startsWith('..') || path.isAbsolute(relative)
    ? folderPath
    : path.join('~', relative)
}

function session(id: string, workspacePath: string, title = id): ProviderHistorySession {
  return { id, workspacePath, title, createdAt: 1000, updatedAt: 2000, revision: '1' }
}

function transcript(id: string, text = 'Reply'): DomainEvent[] {
  return [
    {
      type: 'thread.started',
      thread: { id, provider: 'codex', workspacePath: root, createdAt: 1000 },
    },
    {
      type: 'turn.started',
      turn: { id: `${id}-turn`, threadId: id, status: 'running', createdAt: 1000 },
    },
    {
      type: 'item.completed',
      item: {
        id: `${id}-prompt`,
        turnId: `${id}-turn`,
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'Prompt',
        createdAt: 1000,
      },
    },
    {
      type: 'item.completed',
      item: {
        id: `${id}-reply`,
        turnId: `${id}-turn`,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text,
        createdAt: 1001,
      },
    },
    { type: 'turn.completed', turnId: `${id}-turn`, status: 'completed' },
  ]
}

function codexSource(
  sessions: ProviderHistorySession[],
  overrides: Partial<ProviderHistorySource> = {},
): ProviderHistorySource {
  return {
    list: async () => sessions,
    read: async (saved) => transcript(saved.id),
    ...overrides,
  }
}

/** The parts of T3 Code 0.1.7's `statev2.sqlite` the reader touches. */
function t3Database(
  home: string,
  threads: Array<{
    id: string
    folder: string
    title?: string
    provider?: string
    native?: string
    archived?: boolean
    subagent?: boolean
    deleted?: boolean
    items?: Array<{ type: string; payload: Record<string, unknown> }>
  }>,
): string {
  const userData = path.join(home, 'userdata')
  mkdirSync(path.join(userData, 'attachments'), { recursive: true })
  const db = new DatabaseSync(path.join(userData, 'statev2.sqlite'))
  // One write in all: with one for every statement, each makes and removes a journal file and waits
  // for the disk, which took a test on a busy computer past its limit.
  db.exec('PRAGMA synchronous = OFF; BEGIN')
  db.exec(`
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, workspace_root TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
      default_provider TEXT NOT NULL, active_provider_thread_id TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_provider_threads (
      provider_thread_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);
    CREATE TABLE provider_session_runtime (thread_id TEXT PRIMARY KEY, resume_cursor_json TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, ordinal INTEGER NOT NULL,
      type TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL);
  `)
  threads.forEach((thread, index) => {
    db.prepare('INSERT OR IGNORE INTO projection_projects VALUES (?, ?)').run(
      thread.folder,
      thread.folder,
    )
    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      thread.id,
      thread.folder,
      thread.title ?? thread.id,
      thread.provider ?? 'codex',
      thread.native ? `provider-${thread.id}` : null,
      '2026-10-01T10:00:00.000Z',
      `2026-10-0${index + 2}T10:00:00.000Z`,
      thread.archived ? '2026-10-20T10:00:00.000Z' : null,
      thread.deleted ? '2026-10-21T10:00:00.000Z' : null,
      JSON.stringify(thread.subagent ? { lineage: { relationshipToParent: 'subagent' } } : {}),
    )
    if (thread.native) {
      db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?)').run(
        `provider-${thread.id}`,
        JSON.stringify({ nativeThreadRef: { nativeId: thread.native } }),
      )
    }
    const items = thread.items ?? [
      { type: 'user_message', payload: { text: 'Fix the header' } },
      { type: 'assistant_message', payload: { text: 'Fixed.' } },
    ]
    for (const [ordinal, item] of items.entries()) {
      const id = `${thread.id}-${ordinal}`
      if (item.type.endsWith('_message')) {
        db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?)').run(
          id,
          thread.id,
        )
      }
      db.prepare(
        `INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        thread.id,
        null,
        ordinal,
        item.type,
        'completed',
        '2026-10-02T10:00:00.000Z',
        JSON.stringify(item.payload),
      )
    }
  })
  db.exec('COMMIT')
  db.close()
  return userData
}

async function service(options: {
  sessions?: ProviderHistorySession[]
  source?: ProviderHistorySource
  t3?: string
  opencode?: string
  offered?: (provider: string) => boolean
  /** Runs right after a duplicate was taken off the list. */
  removed?: (id: string) => void
}) {
  const source = options.source ?? codexSource(options.sessions ?? [])
  history = new ProviderHistory(store, [{ provider: 'codex', history: source }], {
    isBusy: () => false,
    changed: () => {},
    log: () => {},
  })
  await history.refresh()
  const finished: Array<(job: ChatImportJob) => void> = []
  const created = new ChatImportService({
    store,
    history: async () => history,
    providerNames: new Map([['codex', 'Codex']]),
    ...(options.offered ? { offered: options.offered } : {}),
    readers: [
      createT3CodeReader({
        attachmentsDir: path.join(root, 'kept-pictures'),
        root: options.t3 ?? path.join(root, 'no-t3'),
      }),
      openCodeChatReader({ root: options.opencode ?? path.join(root, 'no-opencode') }),
    ],
    remove: async (id) => {
      store.beginThreadDelete(id, { keepSessionOut: true })
      options.removed?.(id)
    },
    changed: () => {},
    progress: (job) => {
      if (job.state === 'finished') finished.splice(0).forEach((finish) => finish(job))
    },
    log: () => {},
  })
  services.push(created)
  const run = (ids: string[] | 't3-code') =>
    new Promise<ChatImportJob>((resolve) => {
      finished.push(resolve)
      if (ids === 't3-code') created.startWorkspace(ids)
      else created.start(ids)
    })
  return { service: created, run }
}

describe('chat import scan', () => {
  it('lists saved sessions wherever they ran, not only in projects', async () => {
    const site = folder('site')
    const { service: scanner } = await service({ sessions: [session('one', site, 'Hero spacing')] })
    const scan = await scanner.scan()
    expect(scan.sources).toEqual([
      { id: 'codex', name: 'Codex', provider: 'codex', state: 'ready' },
    ])
    expect(scan.chats).toEqual([
      expect.objectContaining({
        id: 'codex:one',
        title: 'Hero spacing',
        folder: site,
        continuation: 'session',
        imported: false,
      }),
    ])
    expect(scan.folders).toEqual([
      { path: site, name: 'site', label: homeLabel(site), isProject: false, missing: false },
    ])
  })

  it('lists no chats of an agent this build does not offer', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    t3Database(t3, [
      { id: 'left-out', folder: site, provider: 'opencode' },
      { id: 'kept', folder: site, provider: 'claudeAgent' },
    ])
    const { service: scanner } = await service({
      sessions: [session('one', site)],
      t3,
      offered: (provider) => provider === 'claude-code',
    })
    const scan = await scanner.scan()
    expect(scan.sources.map(({ id }) => id)).toEqual(['t3-code'])
    expect(scan.chats.map(({ id }) => id)).toEqual(['t3-code:kept'])
  })

  it('leaves out helper sessions and sessions a chat left', async () => {
    const site = folder('site')
    store.addProject(site)
    store.addThread({ id: 'native', provider: 'codex', projectPath: site, title: 'Mine' })
    store.deleteThread('native', { keepSessionOut: true })
    const { service: scanner } = await service({
      sessions: [
        { ...session('helper', site), internal: true },
        session('native', site),
        session('visible', site),
      ],
    })
    const { chats } = await scanner.scan()
    expect(chats.map(({ id }) => id)).toEqual(['codex:visible'])
  })

  it('leaves out the sessions the app wrote chat titles in', async () => {
    const site = folder('site')
    const { service: scanner } = await service({
      sessions: [
        session('title', path.join(os.tmpdir(), 'tastecode-background-Ab3dE9'), 'Grok chat'),
        session('lookalike', folder('tastecode-background-notes')),
        session('visible', site),
      ],
    })
    const { chats } = await scanner.scan()
    expect(chats.map(({ id }) => id).sort()).toEqual(['codex:lookalike', 'codex:visible'])
  })

  it('says a folder is gone instead of hiding its chats', async () => {
    const gone = path.join(root, 'deleted-folder')
    const { service: scanner } = await service({ sessions: [session('one', gone)] })
    const { folders } = await scanner.scan()
    expect(folders[0]).toMatchObject({ path: gone, missing: true })
  })

  it('reports a source still scanning, and one it could not read, without hiding the rest', async () => {
    const site = folder('site')
    let release!: (sessions: ProviderHistorySession[]) => void
    const pending = new Promise<ProviderHistorySession[]>((resolve) => (release = resolve))
    history = new ProviderHistory(
      store,
      [{ provider: 'codex', history: codexSource([], { list: () => pending }) }],
      { isBusy: () => false, changed: () => {}, log: () => {} },
    )
    const t3 = t3Database(path.join(root, 'broken-t3'), [{ id: 'a', folder: site }])
    writeFileSync(path.join(t3, 'statev2.sqlite'), 'not a database')
    const scanner = new ChatImportService({
      store,
      history: async () => history,
      providerNames: new Map([['codex', 'Codex']]),
      readers: [
        createT3CodeReader({
          attachmentsDir: path.join(root, 'pictures'),
          root: path.join(root, 'broken-t3'),
        }),
      ],
      changed: () => {},
      progress: () => {},
      log: () => {},
    })
    services.push(scanner)
    void history.refresh()
    const scan = await scanner.scan()
    expect(scan.sources).toEqual([
      { id: 'codex', name: 'Codex', provider: 'codex', state: 'scanning' },
      { id: 't3-code', name: 'T3 Code', state: 'failed' },
    ])
    release([])
  })
})

describe('Codex chats with titles in its state index', () => {
  it('keeps the indexed title through the import and the next refresh', async () => {
    const home = path.join(root, 'codex-home')
    const day = path.join(home, 'sessions', '2026', '12', '01')
    mkdirSync(day, { recursive: true })
    const site = folder('site')
    const id = '0b8c2f9e-1111-4222-8333-444455556666'
    const start = Date.parse('2026-12-01T10:00:00Z')
    const at = (i: number) => new Date(start + i * 1000).toISOString()
    const file = path.join(day, `rollout-2026-12-01T10-00-00-${id}.jsonl`)
    writeFileSync(
      file,
      [
        { type: 'session_meta', timestamp: at(0), payload: { id, cwd: site, timestamp: at(0) } },
        {
          type: 'event_msg',
          timestamp: at(1),
          payload: { type: 'user_message', message: 'Codex question about site' },
        },
        {
          type: 'event_msg',
          timestamp: at(2),
          payload: { type: 'agent_message', message: 'Codex answer.' },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    )
    const db = new DatabaseSync(path.join(home, 'state_5.sqlite'))
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, created_at INTEGER, updated_at INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run(
      id,
      file,
      site,
      'Codex: site job 1',
      start / 1000,
      start / 1000 + 3,
    )
    db.close()
    const { service: scanner, run } = await service({
      source: createCodexHistorySource({ codexHome: home }),
    })
    const { chats } = await scanner.scan()
    expect(chats.map((chat) => chat.title)).toEqual(['Codex: site job 1'])
    await run([chats[0]!.id])
    expect(store.thread(`external:codex:${id}`)?.title).toBe('Codex: site job 1')
    await history!.refresh()
    expect(store.thread(`external:codex:${id}`)?.title).toBe('Codex: site job 1')
  })
})

describe('stopping a chat import', () => {
  it('stops before the next chat, keeps the rest listed, and brings them in when asked again', async () => {
    const site = folder('site')
    const { service: scanner, run } = await service({
      sessions: [
        session('one', site, 'One'),
        session('two', site, 'Two'),
        session('three', site, 'Three'),
      ],
    })
    const ids = (await scanner.scan()).chats.map((chat) => chat.id)
    expect(ids).toHaveLength(3)
    expect(scanner.stop()).toBeNull()
    const stopping = run(ids)
    expect(scanner.stop()).toMatchObject({ state: 'running', total: 3 })
    const stopped = await stopping
    expect(stopped).toMatchObject({ state: 'finished', stopped: true, imported: 0, total: 3 })
    // The folder it made a project up front got no chat: no empty project stays behind.
    expect(stopped.projects).toEqual([])
    expect(store.projects().map((one) => one.path)).not.toContain(site)
    const again = await scanner.scan()
    expect(again.chats.filter((chat) => !chat.imported)).toHaveLength(3)
    const rest = await run(ids)
    expect(rest).toMatchObject({ state: 'finished', imported: 3 })
    expect(rest.stopped).toBeUndefined()
  })
})

describe('chat import scan of a failing source', () => {
  it('stops saying scanning once a first listing has failed', async () => {
    const { service: scanner } = await service({
      source: codexSource([], { list: () => Promise.reject(new Error('corrupt index')) }),
    })
    const { sources } = await scanner.scan()
    expect(sources).toEqual([{ id: 'codex', name: 'Codex', provider: 'codex', state: 'failed' }])
  })
})

describe('T3 Code chats', () => {
  it('skips deleted chats, sub-agents and chats without a message', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    t3Database(t3, [
      { id: 'kept', folder: site },
      { id: 'deleted', folder: site, deleted: true },
      { id: 'subagent', folder: site, subagent: true },
      { id: 'blank', folder: site, items: [] },
    ])
    const { service: scanner } = await service({ t3 })
    const { chats } = await scanner.scan()
    expect(chats.map(({ id }) => id)).toEqual(['t3-code:kept'])
  })

  it('folds a chat T3 Code ran on a saved session into one row that continues it', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    t3Database(t3, [{ id: 'thread', folder: site, title: 'Named in T3', native: 'native-1' }])
    const { service: scanner, run } = await service({
      sessions: [session('native-1', site, 'First prompt')],
      t3,
    })
    const { chats } = await scanner.scan()
    expect(chats).toEqual([
      expect.objectContaining({
        id: 't3-code:thread',
        alsoIn: ['codex'],
        continuation: 'session',
        title: 'Named in T3',
      }),
    ])

    await expect(run(['t3-code:thread'])).resolves.toMatchObject({ imported: 1, failed: 0 })

    expect(store.thread('external:codex:native-1')).toMatchObject({
      providerSessionId: 'native-1',
      title: 'Named in T3',
    })
    expect(store.threadNeedsHandover('external:codex:native-1')).toBe(false)
    await history.refresh()
    expect(store.thread('external:codex:native-1')?.title).toBe('Named in T3')
  })

  it('copies a chat whose session ran in another checkout, so it opens in the project', async () => {
    const site = folder('site')
    const checkout = folder('t3-worktree')
    const t3 = path.join(root, 't3')
    t3Database(t3, [{ id: 'thread', folder: site, native: 'native-1' }])
    const { service: scanner, run } = await service({
      sessions: [session('native-1', checkout)],
      t3,
    })
    const { chats } = await scanner.scan()
    expect(chats).toEqual([
      expect.objectContaining({ id: 't3-code:thread', alsoIn: ['codex'], continuation: 'copy' }),
    ])
    await run(['t3-code:thread'])
    expect(store.thread(importedThreadId('t3-code', 'thread'))?.projectPath).toBe(site)
    expect(store.thread('external:codex:native-1')).toBeUndefined()
  })

  it.each([
    ['header', 'UPDATE threads SET closed_at = ?, last_active_at = ?'],
    ['transcript', 'INSERT INTO provider_history_events'],
    ['event links', 'UPDATE provider_history SET loaded_revision'],
    ['handover', 'UPDATE threads SET handover_pending = 1'],
  ])('retries a copy after a disconnect during its %s write', async (_stage, statement) => {
    const site = folder('site')
    const t3 = folder('t3')
    t3Database(t3, [{ id: 'one', folder: site, archived: true }])
    const file = path.join(root, 'tastecode.db')
    store.close()
    store = new Store(file)
    const first = await service({ t3 })
    const key = 't3-code:one'
    const id = importedThreadId('t3-code', 'one')
    await first.service.scan()

    // Closing SQLite rolls back exactly the transaction in flight. Any earlier commit survives.
    const prepare = DatabaseSync.prototype.prepare
    let disconnected = false
    const disconnect = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!disconnected && sql.startsWith(statement)) {
        disconnected = true
        this.close()
      }
      return prepare.call(this, sql)
    })
    try {
      await expect(first.run([key])).resolves.toMatchObject({ failed: 1 })
    } finally {
      disconnect.mockRestore()
    }
    expect(disconnected).toBe(true)
    first.service.close()
    await history.close()
    store = new Store(file)
    const retry = await service({ t3 })
    expect((await retry.service.scan()).chats[0]?.imported).toBe(false)
    expect(store.thread(id)).toBeUndefined()
    await expect(retry.run([key])).resolves.toMatchObject({ imported: 1, failed: 0 })
    expect(store.thread(id)).toMatchObject({
      closedAt: Date.parse('2026-10-02T10:00:00.000Z'),
      lastActiveAt: Date.parse('2026-10-02T10:00:00.000Z'),
    })
    expect(store.threadNeedsHandover(id)).toBe(true)
    expect(
      store
        .history(id)
        .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item.text] : [])),
    ).toEqual(['Fix the header', 'Fixed.'])
    expect(await store.localHistory(id)).toEqual([])
    expect((await retry.service.scan()).chats[0]?.imported).toBe(true)
  })

  it('offers a header-only copy left by an interrupted older import', async () => {
    const site = folder('site')
    const t3 = folder('t3')
    t3Database(t3, [{ id: 'one', folder: site, archived: true }])
    const id = importedThreadId('t3-code', 'one')
    store.addProject(site)
    store.addThread({ id, provider: 'codex', projectPath: site, title: 'one', createdAt: 1000 })
    const retry = await service({ t3 })
    expect((await retry.service.scan()).chats[0]?.imported).toBe(false)
    await expect(retry.run(['t3-code:one'])).resolves.toMatchObject({ imported: 1, failed: 0 })
    expect(store.thread(id)?.closedAt).toBe(Date.parse('2026-10-02T10:00:00.000Z'))
    expect(store.threadNeedsHandover(id)).toBe(true)
    expect(store.history(id).filter(({ event }) => event.type === 'item.completed')).toHaveLength(2)
  })

  it('leaves no empty chat when a copy cannot be stored, so it can be imported again', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    t3Database(t3, [{ id: 'thread', folder: site }])
    const { service: scanner, run } = await service({ t3 })
    await scanner.scan()
    const threadId = importedThreadId('t3-code', 'thread')
    vi.spyOn(store, 'rearmThreadHandover').mockImplementationOnce(() => {
      throw new Error('database or disk is full')
    })
    await expect(run(['t3-code:thread'])).resolves.toMatchObject({ imported: 0, failed: 1 })
    expect(store.thread(threadId)).toBeUndefined()

    expect((await scanner.scan()).chats).toEqual([
      expect.objectContaining({ id: 't3-code:thread', imported: false }),
    ])
    await expect(run(['t3-code:thread'])).resolves.toMatchObject({ imported: 1, failed: 0 })
    expect(store.thread(threadId)).toBeDefined()
  })

  it('copies the transcript, hands it to the next session and keeps the source untouched', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    const userData = t3Database(t3, [
      {
        id: 'thread',
        folder: site,
        title: 'Copied chat',
        provider: 'claudeAgent',
        archived: true,
        items: [
          {
            type: 'user_message',
            payload: {
              text: 'Fix the header',
              startedAt: '2026-10-01T10:00:00.000Z',
              attachments: [{ type: 'image', id: 'shot', mimeType: 'image/png', name: 'shot.png' }],
            },
          },
          { type: 'reasoning', payload: { text: 'Checking the layout' } },
          { type: 'command_execution', payload: { input: 'pnpm test', output: 'passed' } },
          {
            type: 'file_change',
            payload: { fileName: 'src/header.tsx', diffStr: '--- a\n+++ b\n@@ -1 +1 @@\n-a\n+b\n' },
          },
          {
            type: 'dynamic_tool',
            payload: { toolName: 'read', input: { path: 'a.ts' }, output: 'x'.repeat(100_000) },
          },
          { type: 'checkpoint', payload: {} },
          { type: 'assistant_message', payload: { text: 'Fixed.' } },
        ],
      },
    ])
    writeFileSync(path.join(userData, 'attachments', 'shot.png'), 'picture')
    const before = readFileSync(path.join(userData, 'statev2.sqlite'))
    const stamp = statSync(path.join(userData, 'statev2.sqlite')).mtimeMs

    const { service: scanner, run } = await service({ t3 })
    await scanner.scan()
    await expect(run(['t3-code:thread'])).resolves.toMatchObject({
      imported: 1,
      projects: [site],
    })

    const id = importedThreadId('t3-code', 'thread')
    expect(store.thread(id)).toMatchObject({
      title: 'Copied chat',
      provider: 'claude-code',
      projectPath: site,
    })
    expect(store.thread(id)?.providerSessionId).toBeUndefined()
    expect(store.thread(id)?.closedAt).toBeDefined()
    expect(store.threadNeedsHandover(id)).toBe(true)

    const items = store
      .history(id)
      .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item] : []))
    expect(items.map(({ type }) => type)).toEqual([
      'message',
      'reasoning',
      'command',
      'file_change',
      'tool_call',
      'message',
    ])
    expect(items[2]).toMatchObject({ command: 'pnpm test', text: 'passed' })
    expect(items[3]).toMatchObject({ path: 'src/header.tsx', linesAdded: 1, linesRemoved: 1 })
    expect(items[4]?.text?.length).toBeLessThan(70_000)
    const kept = path.join(root, 'kept-pictures', 't3-code', 'shot.png')
    expect(items[0]?.attachments).toEqual([kept])
    expect(readFileSync(kept, 'utf8')).toBe('picture')

    expect(readFileSync(path.join(userData, 'statev2.sqlite')).equals(before)).toBe(true)
    expect(statSync(path.join(userData, 'statev2.sqlite')).mtimeMs).toBe(stamp)
  })

  it.each([
    ['there is no newer one', undefined],
    ['the newer one is damaged', 'not a database'],
    ['the newer one holds no chats', ''],
  ])('reads the older database of T3 Code when %s', async (_when, newer) => {
    const site = folder('site')
    const userData = path.join(root, 't3', 'userdata')
    mkdirSync(userData, { recursive: true })
    const db = new DatabaseSync(path.join(userData, 'state.sqlite'))
    db.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, workspace_root TEXT NOT NULL);
      CREATE TABLE projection_threads (
        thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, archived_at TEXT);
      CREATE TABLE provider_session_runtime (
        thread_id TEXT PRIMARY KEY, provider_name TEXT NOT NULL, resume_cursor_json TEXT);
      CREATE TABLE projection_thread_messages (
        message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, turn_id TEXT, role TEXT NOT NULL,
        text TEXT NOT NULL, created_at TEXT NOT NULL, attachments_json TEXT);
    `)
    db.prepare('INSERT INTO projection_projects VALUES (?, ?)').run('p', site)
    db.prepare('INSERT INTO projection_threads VALUES (?, ?, ?, ?, ?, NULL, NULL)').run(
      'old',
      'p',
      'From the older build',
      '2026-07-01T10:00:00.000Z',
      '2026-07-02T10:00:00.000Z',
    )
    db.prepare('INSERT INTO provider_session_runtime VALUES (?, ?, ?)').run(
      'old',
      'claudeAgent',
      JSON.stringify({ resume: 'session-1' }),
    )
    const message = db.prepare(
      'INSERT INTO projection_thread_messages VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    message.run('m1', 'old', 't1', 'user', 'Hello', '2026-07-01T10:00:00.000Z', null)
    message.run('m2', 'old', 't1', 'reasoning', 'Thinking', '2026-07-01T10:00:01.000Z', null)
    message.run('m3', 'old', 't1', 'assistant', 'Hi', '2026-07-02T10:00:00.000Z', null)
    db.exec(
      "ALTER TABLE projection_threads ADD pinned_at TEXT; ALTER TABLE projection_threads ADD pin_order_key TEXT; UPDATE projection_threads SET pinned_at='2026-07-01',pin_order_key='aZ'",
    )
    db.close()
    if (newer !== undefined) writeFileSync(path.join(userData, 'statev2.sqlite'), newer)

    const { service: scanner, run } = await service({ t3: path.join(root, 't3') })
    const { chats } = await scanner.scan()
    expect(chats).toEqual([
      expect.objectContaining({ provider: 'claude-code', title: 'From the older build' }),
    ])
    await run(['t3-code:old'])
    expect(store.sidebarThreads()[0]).toMatchObject({ pinned: true, pinOrder: 'aZ' })
    const id = importedThreadId('t3-code', 'old')
    const types = () =>
      store
        .history(id)
        .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item.type] : []))
    expect(types()).toEqual(['message', 'reasoning', 'message'])

    // An older state of the same chat takes nothing out of the copy.
    const active = store.thread(id)?.lastActiveAt
    const older = new DatabaseSync(path.join(userData, 'state.sqlite'))
    older.exec(`
      DELETE FROM projection_thread_messages WHERE message_id = 'm3';
      UPDATE projection_threads SET updated_at = '2026-07-01T10:00:01.000Z';
    `)
    older.close()
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 0, matched: 1 })
    expect(types()).toEqual(['message', 'reasoning', 'message'])
    expect(store.thread(id)?.lastActiveAt).toBe(active)
  })
})

describe('full T3 Code import', () => {
  it('keeps projects, native sessions, copy-only providers, and pin order across a retry', async () => {
    const site = folder('site')
    const empty = folder('empty')
    const t3 = path.join(root, 't3')
    const dir = t3Database(t3, [
      { id: 'active', folder: site, provider: 'claudeAgent_1' },
      { id: 'old', folder: site, native: 'native', archived: true },
      { id: 'disabled', folder: site, provider: 'acpRegistry_devin' },
      { id: 'gone', folder: folder('gone') },
    ])
    const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
    db.exec(`
      ALTER TABLE projection_projects ADD title TEXT;
      ALTER TABLE projection_projects ADD pinned_at TEXT;
      ALTER TABLE projection_projects ADD deleted_at TEXT;
      ALTER TABLE projection_projects ADD created_at TEXT;
      UPDATE projection_projects SET deleted_at='2026-10-15' WHERE project_id=(SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id='gone');
      UPDATE projection_projects SET title='Site name',pinned_at='2026-10-03',created_at='2026-08-03' WHERE deleted_at IS NULL;
      UPDATE orchestration_v2_projection_threads SET payload_json='{"pinnedAt":"2026-10-02","pinOrderKey":"ab","modelSelection":{"model":"opus","options":[{"id":"effort","value":"high"}]}}' WHERE thread_id='active';
      UPDATE orchestration_v2_projection_threads SET payload_json='{"pinnedAt":"2026-10-01","pinOrderKey":"aa"}' WHERE thread_id='old';
    `)
    db.prepare(
      "INSERT INTO projection_projects(project_id,workspace_root,title) VALUES('empty',?,'Empty project')",
    ).run(empty)
    db.close()
    const { service: scanner, run } = await service({
      t3,
      sessions: [session('native', site), session('unrelated', site)],
      offered: (provider) => provider !== 'acp',
    })
    expect(() => scanner.startWorkspace('t3-code')).toThrow('no longer listed')
    const scan = await scanner.scan()
    expect(scan.sources.find((one) => one.id === 't3-code')?.workspace).toEqual({
      projects: 2,
      chats: 3,
      pinned: 2,
      archived: 1,
      unavailable: 1,
    })
    expect(scan.chats.find((one) => one.id === 't3-code:active')).toMatchObject({
      pinned: true,
      provider: 'claude-code',
    })
    expect(scan.folders).toContainEqual(
      expect.objectContaining({ path: empty, name: 'Empty project' }),
    )
    expect(store.projects()).toHaveLength(0)
    await expect(run('t3-code')).resolves.toMatchObject({
      imported: 3,
      matched: 0,
      failed: 0,
      workspace: 't3-code',
    })
    const active = importedThreadId('t3-code', 'active')
    expect(store.project(site)).toMatchObject({
      name: 'Site name',
      pinned: true,
      createdAt: Date.parse('2026-08-03'),
    })
    expect(store.project(empty)?.name).toBe('Empty project')
    expect(store.threadSettings(active)).toMatchObject({ model: 'opus', effort: 'high' })
    expect(store.thread('imported:t3-code:disabled')).toMatchObject({
      provider: 'acp',
      agent: 'devin',
    })
    expect(store.sidebarThreads()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: active, pinned: true, pinOrder: 'ab' }),
        expect.objectContaining({ id: 'external:codex:native', pinned: true, pinOrder: 'aa' }),
      ]),
    )
    store.setThreadPinned(active, false)
    store.setThreadSettings(active, { model: 'mine' })
    store.renameProject(site, 'Local name')
    store.renameThread(active, 'Local chat')
    await expect(run('t3-code')).resolves.toMatchObject({
      projects: [],
      imported: 0,
      matched: 3,
      failed: 0,
    })
    await history.refresh()
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({
      projects: [],
      imported: 0,
      matched: 3,
      failed: 0,
    })
    expect(store.project(site)?.name).toBe('Local name')
    expect(store.thread(active)).toMatchObject({ title: 'Local chat', pinned: true })
    expect(store.threadSettings(active).model).toBe('mine')
    expect(store.thread('external:codex:native')?.closedAt).toBeUndefined()
    expect(store.thread('external:codex:native')?.lifecycle).toEqual({
      state: 'settled',
      reason: 'manual',
      settledAt: Date.parse('2026-10-20T10:00:00.000Z'),
    })
    expect(store.thread('external:codex:unrelated')).toBeUndefined()
    expect(store.threads()).toHaveLength(3)
  })

  it('brings chats in newest first, by their last message and not by when T3 Code tidied them', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    // T3 Code last wrote them in this order: old, middle, new.
    const dir = t3Database(t3, [
      { id: 'new', folder: site },
      { id: 'middle', folder: site },
      { id: 'old', folder: site },
    ])
    const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
    db.exec(`
      ALTER TABLE orchestration_v2_projection_messages ADD updated_at TEXT;
      ALTER TABLE orchestration_v2_projection_messages ADD created_at TEXT;
      UPDATE orchestration_v2_projection_messages SET updated_at = CASE thread_id
        WHEN 'new' THEN '2026-09-03' WHEN 'middle' THEN '2026-09-02' ELSE '2026-09-01' END;
      UPDATE orchestration_v2_projection_messages SET created_at = updated_at;
    `)
    db.close()
    const { service: scanner, run } = await service({ t3 })
    await scanner.scan()
    await run('t3-code')
    const ids = ['new', 'middle', 'old'].map((id) => importedThreadId('t3-code', id))
    const dates = ids.map((id) => store.thread(id)?.lastActiveAt)
    expect(dates).toEqual(['2026-09-03', '2026-09-02', '2026-09-01'].map((day) => Date.parse(day)))
    const added = ids.map((id) => store.history(id)[0]!.seq)
    expect(added).toEqual([...added].sort((a, b) => a - b))

    // An earlier import used T3 Code's date. One used here since keeps its own.
    const wrong = Date.parse('2026-10-04T10:00:00.000Z')
    store.setThreadLastActive(ids[2]!, wrong)
    store.append(ids[1]!, {
      type: 'turn.started',
      turn: { id: 'mine', threadId: ids[1]!, status: 'running', createdAt: wrong },
    })
    store.setThreadLastActive(ids[1]!, wrong)
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 0, matched: 3 })
    expect(store.thread(ids[2]!)?.lastActiveAt).toBe(dates[2])
    expect(store.thread(ids[1]!)?.lastActiveAt).toBe(wrong)
  })

  // Older builds did not list what Codex had compressed, so an import knew nothing of it.
  describe('sessions no listing had when their project was imported', () => {
    const at = (time: string) => Date.parse(`2026-10-${time}Z`)
    const dated = (id: string, site: string, from: string, to: string) => ({
      ...session(id, site),
      createdAt: at(from),
      updatedAt: at(to),
    })

    it('stay out like the others that were not chosen, and are offered', async () => {
      const site = folder('site')
      const seen = [
        dated('wanted', site, '02T10:00', '02T11:00'),
        dated('left', site, '03T10:00', '03T11:00'),
      ]
      const { service: importer, run } = await service({ sessions: seen })
      await importer.scan()
      await run(['codex:wanted'])
      const ids = () => store.threads(site).map(({ id }) => id)
      expect(ids()).toEqual(['external:codex:wanted'])
      await history.close()

      const compressed = dated('compressed', site, '01T10:00', '01T11:00')
      const later = dated('later', site, '05T10:00', '05T11:00')
      const { service: after } = await service({ sessions: [...seen, compressed, later] })
      expect(ids().toSorted()).toEqual(['external:codex:later', 'external:codex:wanted'])
      const { chats } = await after.scan()
      expect(chats.find(({ id }) => id === 'codex:compressed')).toMatchObject({ imported: false })
    })

    it('do not stand beside the copy of the same chat', async () => {
      const site = folder('site')
      const t3 = path.join(root, 't3')
      t3Database(t3, [{ id: 'thread', folder: site, title: 'Named in T3', native: 'native-1' }])
      const { service: importer, run } = await service({ t3 })
      await importer.scan()
      await run('t3-code')
      const ids = () => store.threads(site).map(({ id }) => id)
      expect(ids()).toEqual(['imported:t3-code:thread'])
      await history.close()

      // Gone on with here: that says nothing about when it was imported.
      store.setThreadLastActive('imported:t3-code:thread', at('20T10:00'))
      const later = dated('later', site, '05T10:00', '05T11:00')
      await service({ t3, sessions: [dated('native-1', site, '02T09:59', '02T10:00'), later] })
      expect(ids().toSorted()).toEqual(['external:codex:later', 'imported:t3-code:thread'])
    })

    it('do not stand beside it either in a project with the date of its app', async () => {
      const site = folder('site')
      const t3 = path.join(root, 't3')
      const dir = t3Database(t3, [
        { id: 'thread', folder: site, title: 'Named in T3', native: 'native-1' },
      ])
      const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
      db.exec(`
        ALTER TABLE projection_projects ADD created_at TEXT;
        UPDATE projection_projects SET created_at = '2026-08-03';
      `)
      db.close()
      const seen = dated('left', site, '01T20:00', '01T21:00')
      const { service: importer, run } = await service({ t3, sessions: [seen] })
      await importer.scan()
      await run('t3-code')
      expect(store.project(site)?.createdAt).toBe(Date.parse('2026-08-03'))
      await history.close()

      await service({ t3, sessions: [seen, dated('native-1', site, '01T10:00', '02T10:00')] })
      expect(store.threads(site).map(({ id }) => id)).toEqual(['imported:t3-code:thread'])
    })

    it('are new where they went on since, as one forked in the terminal does', async () => {
      const site = folder('site')
      const t3 = path.join(root, 't3')
      const copied = folder('copied')
      t3Database(t3, [{ id: 'thread', folder: copied, title: 'Named in T3', native: 'native-1' }])
      const seen = [
        dated('wanted', site, '02T10:00', '02T11:00'),
        dated('left', site, '03T10:00', '03T11:00'),
      ]
      const { service: importer, run } = await service({ t3, sessions: seen })
      await importer.scan()
      await run(['codex:wanted'])
      await run('t3-code')
      await history.close()

      const fork = (id: string, project: string) => ({
        ...dated(id, project, '02T09:59', '02T10:00'),
        updatedAt: Date.now() + 60_000,
      })
      await service({ t3, sessions: [...seen, fork('fork', site), fork('fork-2', copied)] })
      expect(store.thread('external:codex:fork')).toBeDefined()
      expect(store.thread('external:codex:fork-2')).toBeDefined()
      expect(store.thread('external:codex:left')).toBeUndefined()
    })

    it('come in once somebody goes on in them, unlike those left out or removed', async () => {
      const site = folder('site')
      const wanted = dated('wanted', site, '02T10:00', '02T11:00')
      const left = dated('left', site, '03T10:00', '03T11:00')
      const { service: importer, run } = await service({ sessions: [wanted, left] })
      await importer.scan()
      await run(['codex:wanted'])
      const ids = () => store.threads(site).map(({ id }) => id)
      const listed = async (...sessions: ProviderHistorySession[]) => {
        await history.close()
        await service({ sessions })
        return ids().toSorted()
      }
      const compressed = dated('compressed', site, '01T10:00', '01T11:00')
      expect(await listed(wanted, left, compressed)).toEqual(['external:codex:wanted'])

      const goneOn = (one: ProviderHistorySession, later = 0) => ({
        ...one,
        updatedAt: Date.now() + 60_000 + later,
      })
      const both = ['external:codex:compressed', 'external:codex:wanted']
      expect(await listed(wanted, goneOn(left), goneOn(compressed))).toEqual(both)
      // Now it is a chat like any other: removed, it stays so.
      store.deleteThread('external:codex:compressed')
      expect(await listed(wanted, left, goneOn(compressed, 60_000))).toEqual([
        'external:codex:wanted',
      ])
    })

    it('stay out when the copy that stood for them is removed', async () => {
      const site = folder('site')
      const t3 = path.join(root, 't3')
      t3Database(t3, [{ id: 'thread', folder: site, title: 'Named in T3', native: 'native-1' }])
      const { service: importer, run } = await service({ t3 })
      await importer.scan()
      await run('t3-code')
      const native = dated('native-1', site, '02T09:59', '02T10:00')
      for (const removed of [false, true]) {
        if (removed) store.deleteThread('imported:t3-code:thread')
        await history.close()
        await service({ t3, sessions: [native] })
        expect(store.thread('external:codex:native-1')).toBeUndefined()
      }
      // A new name in Codex gives it a later date, and its chat stays removed.
      await history.close()
      await service({
        t3,
        sessions: [{ ...native, title: 'Renamed', updatedAt: Date.now() + 60_000 }],
      })
      expect(store.threads(site)).toEqual([])
    })

    it('stay out when the copy that stood for them is archived, also among sessions left out', async () => {
      const site = folder('site')
      const t3 = path.join(root, 't3')
      t3Database(t3, [{ id: 'thread', folder: site, title: 'Named in T3', native: 'native-1' }])
      const { service: importer, run } = await service({ t3 })
      await importer.scan()
      await run('t3-code')
      const native = dated('native-1', site, '02T09:59', '02T10:00')
      // One nobody chose spans the same time, so that rule covers the session as well.
      history.holdBack('codex', dated('left', site, '02T09:00', '02T12:00'))
      const listed = async (...sessions: ProviderHistorySession[]) => {
        await history.close()
        await service({ t3, sessions })
        return store.threads(site).map(({ id }) => id)
      }
      expect(await listed(native)).toEqual(['imported:t3-code:thread'])
      store.closeThread('imported:t3-code:thread')
      expect(await listed({ ...native, updatedAt: Date.now() + 60_000 })).toEqual([
        'imported:t3-code:thread',
      ])
    })

    it('are all there in a project nobody imported', async () => {
      const site = folder('site')
      store.addProject(site)
      const seen = dated('seen', site, '03T10:00', '03T11:00')
      await service({ sessions: [seen] })
      await history.close()
      await service({ sessions: [seen, dated('compressed', site, '01T10:00', '01T11:00')] })
      expect(store.threads(site)).toHaveLength(2)
    })
  })

  it('removes the provider chats a copy holds in full, and keeps those that have more', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    const dir = t3Database(t3, [{ id: 'chat', folder: site, native: 'last' }])
    const said = Date.parse('2026-10-02T10:00:00.000Z')
    const provider = (id: string) => [
      `provider-${id}`,
      JSON.stringify({ appThreadId: 'chat', nativeThreadRef: { nativeId: id } }),
    ]
    const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
    db.exec(`
      ALTER TABLE orchestration_v2_projection_messages ADD updated_at TEXT;
      ALTER TABLE orchestration_v2_projection_messages ADD created_at TEXT;
      UPDATE orchestration_v2_projection_messages
        SET updated_at = '2026-10-02T10:00:00.000Z', created_at = '2026-10-02T10:00:00.000Z';
    `)
    const add = db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?)')
    for (const id of ['first', 'closed-late', 'went-on', 'answered', 'lost', 'unreadable'])
      add.run(...provider(id))
    db.close()
    store.addProject(site)
    const at = (id: string, updatedAt: number) => ({ ...session(id, site), updatedAt })
    const later = said + 3_600_000
    const sessions = [
      at('last', said),
      at('first', said),
      at('closed-late', later),
      at('went-on', later),
      at('answered', said),
      at('unrelated', said),
      at('unreadable', later),
      at('lost', later),
    ]
    const { service: scanner, run } = await service({
      t3,
      source: codexSource(sessions, {
        read: async ({ id }) =>
          (id === 'lost' || id === 'unreadable' ? [] : transcript(id)).map((event) =>
            event.type === 'item.completed'
              ? { ...event, item: { ...event.item, createdAt: id === 'went-on' ? later : said } }
              : event,
          ),
      }),
    })
    store.append('external:codex:answered', {
      type: 'turn.started',
      turn: { id: 'mine', threadId: 'external:codex:answered', status: 'running', createdAt: said },
    })
    store.setThreadPinned('external:codex:first', true)
    // Its file is deleted, while the other one is there and only fails to be read.
    sessions.pop()
    await history.refresh()
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 1, duplicates: 4, failed: 0 })
    const left = [
      'external:codex:answered',
      'external:codex:unreadable',
      'external:codex:unrelated',
      'external:codex:went-on',
      importedThreadId('t3-code', 'chat'),
    ]
    const ids = () =>
      store
        .threads()
        .map(({ id }) => id)
        .sort()
    expect(ids()).toEqual(left)
    expect(store.thread(left[4]!)?.pinned).toBe(true)

    // Neither the next listing nor another import brings them back.
    await history.refresh()
    await scanner.scan()
    expect(await run('t3-code')).not.toHaveProperty('duplicates')
    expect(ids()).toEqual(left)
  })

  it('keeps a provider chat with a prompt the copy lacks, and one written in meanwhile', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    const dir = t3Database(t3, [{ id: 'chat', folder: site, native: 'last' }])
    const said = Date.parse('2026-10-02T10:00:00.000Z')
    const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
    const add = db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?)')
    for (const id of ['terminal', 'busy'])
      add.run(
        `provider-${id}`,
        JSON.stringify({ appThreadId: 'chat', nativeThreadRef: { nativeId: id } }),
      )
    db.close()
    store.addProject(site)
    const { service: scanner, run } = await service({
      t3,
      source: codexSource(
        ['last', 'terminal', 'busy'].map((id) => ({ ...session(id, site), updatedAt: said })),
        {
          read: async ({ id }) =>
            transcript(id).map((event) =>
              event.type === 'item.completed'
                ? {
                    ...event,
                    item: {
                      ...event.item,
                      // Written in a terminal an hour before the copy ends.
                      createdAt: id === 'terminal' ? said - 3_600_000 : said,
                    },
                  }
                : event,
            ),
        },
      ),
      // The person writes in the other one while the first duplicate goes.
      removed: (id) => {
        const other = id === 'external:codex:busy' ? 'external:codex:last' : 'external:codex:busy'
        store.append(other, {
          type: 'turn.started',
          turn: { id: 'mine', threadId: other, status: 'running', createdAt: said },
        })
      },
    })
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 1, duplicates: 1, failed: 0 })
    expect(store.thread('external:codex:terminal')).toBeDefined()
    expect(
      ['busy', 'last'].filter((id) => store.thread(`external:codex:${id}`) !== undefined),
    ).toHaveLength(1)
  })

  it('keeps a provider chat with a picture, a prompt of its own or a turn not read yet', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    const dir = t3Database(t3, [{ id: 'chat', folder: site, native: 'same' }])
    const said = Date.parse('2026-10-02T10:00:00.000Z')
    const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
    const add = db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?)')
    for (const id of ['picture', 'other', 'grown'])
      add.run(
        `provider-${id}`,
        JSON.stringify({ appThreadId: 'chat', nativeThreadRef: { nativeId: id } }),
      )
    db.close()
    const picture = path.join(root, 'shot.png')
    writeFileSync(picture, 'picture')
    store.addProject(site)
    let grown = false
    const sessions = ['same', 'picture', 'other', 'grown'].map((id) => session(id, site))
    const { service: scanner, run } = await service({
      t3,
      source: codexSource(sessions, {
        read: async ({ id }) =>
          transcript(id).flatMap((event): DomainEvent[] => {
            if (event.type !== 'item.completed') return [event]
            const item = { ...event.item, createdAt: said }
            if (item.role !== 'user') return [{ ...event, item }]
            // The copy's one prompt, with the context its app put around it.
            const text = id === 'other' ? 'Say in a terminal' : 'Context\nFix the header'
            const prompt = { ...item, text, createdAt: said + 30_000 }
            if (id === 'picture') return [{ ...event, item: { ...prompt, attachments: [picture] } }]
            if (id !== 'grown' || !grown) return [{ ...event, item: prompt }]
            const more = { ...item, id: 'more', text: 'And on', createdAt: said - 3_600_000 }
            return [
              { ...event, item: prompt },
              { ...event, item: more },
            ]
          }),
      }),
    })
    // Read before the person went on with it in a terminal.
    await history.load('external:codex:grown')
    grown = true
    sessions[3]!.revision = '2'
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 1, duplicates: 1, failed: 0 })
    expect(
      sessions
        .map(({ id }) => id)
        .filter((id) => store.thread(`external:codex:${id}`) !== undefined),
    ).toEqual(['picture', 'other', 'grown'])
  })

  it('adds what a chat went on with in T3 Code since it was imported', async () => {
    const t3 = path.join(root, 't3')
    const dir = t3Database(t3, [{ id: 'chat', folder: folder('site') }])
    const { service: scanner, run } = await service({ t3 })
    await scanner.scan()
    await run('t3-code')
    const id = importedThreadId('t3-code', 'chat')
    const texts = () =>
      store
        .history(id)
        .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item.text] : []))
    expect(texts()).toEqual(['Fix the header', 'Fixed.'])

    const goOn = (ordinal: number, text: string, day: string) => {
      const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
      db.prepare(
        "INSERT INTO orchestration_v2_projection_turn_items VALUES (?, 'chat', NULL, ?, 'user_message', 'completed', ?, ?)",
      ).run(`chat-${ordinal}`, ordinal, day, JSON.stringify({ text }))
      db.prepare('UPDATE orchestration_v2_projection_threads SET updated_at = ?').run(day)
      db.close()
    }
    goOn(2, 'And the footer', '2026-10-05T10:00:00.000Z')
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 0, matched: 1, failed: 0 })
    expect(texts()).toEqual(['Fix the header', 'Fixed.', 'And the footer'])

    // Once answered here, the chat is its own.
    store.append(id, {
      type: 'turn.started',
      turn: { id: 'mine', threadId: id, status: 'running', createdAt: 1 },
    })
    goOn(3, 'And the sidebar', '2026-10-06T10:00:00.000Z')
    await scanner.scan()
    await run('t3-code')
    expect(texts()).toEqual(['Fix the header', 'Fixed.', 'And the footer'])
  })

  it('leaves out the chats deleted here, unless one is chosen by itself', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    t3Database(t3, [
      { id: 'kept', folder: site },
      { id: 'copied', folder: site },
      { id: 'resumed', folder: site, native: 'native' },
    ])
    const { service: scanner, run } = await service({ t3, sessions: [session('native', site)] })
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 3 })
    for (const id of [importedThreadId('t3-code', 'copied'), 'external:codex:native'])
      store.beginThreadDelete(id, { keepSessionOut: true })

    await history.refresh()
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({
      imported: 0,
      matched: 1,
      deleted: 2,
      done: 3,
      failed: 0,
    })
    expect(store.threads()).toHaveLength(1)

    await scanner.scan()
    await expect(run(['t3-code:copied'])).resolves.toMatchObject({ imported: 1 })
    expect(store.thread(importedThreadId('t3-code', 'copied'))).toBeDefined()
    // Back again, it counts as here.
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ matched: 2, deleted: 1 })
  })

  it('copies a chat whose session is archived at its provider, which is in no list here', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    t3Database(t3, [{ id: 'chat', folder: site, native: 'native' }])
    store.addProject(site)
    const { service: scanner, run } = await service({
      t3,
      sessions: [{ ...session('native', site), archived: true }],
    })
    expect(store.thread('external:codex:native')?.closedAt).toBeDefined()
    const { chats } = await scanner.scan()
    expect(chats).toEqual([
      expect.objectContaining({ id: 't3-code:chat', imported: false, continuation: 'copy' }),
    ])
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 1, matched: 0, failed: 0 })
    expect(store.thread(importedThreadId('t3-code', 'chat'))?.closedAt).toBeUndefined()
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ imported: 0, matched: 1 })
  })

  it('keeps a chat whose file cannot be copied, and a file T3 Code no longer has', async () => {
    const t3 = path.join(root, 't3')
    const attached = (id: string) => ({
      type: 'user_message',
      payload: {
        text: `With ${id}`,
        attachments: [{ id, name: `${id}.pdf`, mimeType: 'application/pdf' }],
      },
    })
    const dir = t3Database(t3, [
      { id: 'chat', folder: folder('site'), items: [attached('paper'), attached('locked')] },
    ])
    for (const id of ['paper', 'locked'])
      writeFileSync(path.join(dir, 'attachments', `${id}.pdf`), id)
    const kept = path.join(root, 'kept-pictures', 't3-code')
    copying.fails = path.join(kept, 'locked.pdf')
    const { service: scanner, run } = await service({ t3 })
    const id = importedThreadId('t3-code', 'chat')
    const items = () =>
      store
        .history(id)
        .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item] : []))
    try {
      await scanner.scan()
      await expect(run('t3-code')).resolves.toMatchObject({ imported: 1, failed: 0 })
    } finally {
      copying.fails = undefined
    }
    expect(items().map(({ text, attachments }) => ({ text, attachments }))).toEqual([
      { text: 'With paper', attachments: [path.join(kept, 'paper.pdf')] },
      { text: 'With locked\n[Attachment unavailable: locked.pdf]', attachments: undefined },
    ])

    // The next import brings the file that was only locked.
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ matched: 1, failed: 0 })
    expect(items()[1]).toMatchObject({
      text: 'With locked',
      attachments: [path.join(kept, 'locked.pdf')],
    })

    // T3 Code cleared its files, and the chat went on there: the copy here still has its own.
    rmSync(path.join(dir, 'attachments', 'paper.pdf'))
    const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
    db.prepare(
      "INSERT INTO orchestration_v2_projection_turn_items VALUES ('chat-2', 'chat', NULL, 2, 'user_message', 'completed', ?, ?)",
    ).run('2026-10-05T10:00:00.000Z', JSON.stringify({ text: 'And on' }))
    db.exec(
      "UPDATE orchestration_v2_projection_threads SET updated_at = '2026-10-05T10:00:00.000Z'",
    )
    db.close()
    await scanner.scan()
    await expect(run('t3-code')).resolves.toMatchObject({ matched: 1, failed: 0 })
    expect(items()[0]).toMatchObject({
      text: 'With paper',
      attachments: [path.join(kept, 'paper.pdf')],
    })
    expect(items().at(-1)?.text).toBe('And on')
  })

  it('shortens a very long command output, as it does a tool result', async () => {
    const t3 = path.join(root, 't3')
    t3Database(t3, [
      {
        id: 'chat',
        folder: folder('site'),
        items: [
          { type: 'user_message', payload: { text: 'Build it' } },
          {
            type: 'command_execution',
            payload: { input: 'build', output: `${'x'.repeat(200_000)} failed` },
          },
        ],
      },
    ])
    const { service: scanner, run } = await service({ t3 })
    await scanner.scan()
    await run('t3-code')
    const command = store
      .history(importedThreadId('t3-code', 'chat'))
      .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item] : []))
      .find((item) => item.type === 'command')
    expect(command?.command).toBe('build')
    expect(command?.text?.length).toBeLessThan(65_000)
    expect(command?.text).toContain('shortened on import')
    expect(command?.text).toMatch(/x failed$/)
  })

  it('can import only an empty project', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    t3Database(t3, [{ id: 'empty', folder: site, items: [] }])
    const { service: scanner, run } = await service({ t3 })
    expect((await scanner.scan()).chats).toEqual([])
    await expect(run('t3-code')).resolves.toMatchObject({ projects: [site], total: 0, failed: 0 })
    expect(store.project(site)).toBeDefined()
  })

  it('restores a pin to an existing native chat and uses a copy when another native session is unreadable', async () => {
    const site = folder('existing')
    const other = folder('other')
    const t3 = path.join(root, 't3')
    const dir = t3Database(t3, [
      { id: 't1', folder: site, native: 'here' },
      { id: 't2', folder: other, native: 'missing' },
    ])
    const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
    db.exec(
      `UPDATE orchestration_v2_projection_threads SET payload_json='{"pinnedAt":"2026-10-02"}'`,
    )
    db.close()
    store.addProject(site)
    store.addThread({
      id: 'mine',
      provider: 'codex',
      providerSessionId: 'here',
      projectPath: site,
      title: 'My name',
    })
    const { service: scanner, run } = await service({
      t3,
      source: codexSource([session('here', site), session('missing', other)], {
        read: async () => [],
      }),
    })
    const { chats } = await scanner.scan()
    expect(chats.find((chat) => chat.id === 't3-code:t2')?.continuation).toBe('session')
    await expect(run('t3-code')).resolves.toMatchObject({ matched: 1, imported: 1, failed: 0 })
    expect(store.thread('mine')).toMatchObject({ title: 'My name', pinned: true })
    expect(store.thread('imported:t3-code:t2')).toMatchObject({ pinned: true })
    expect(store.thread('external:codex:missing')).toBeUndefined()
    expect(store.threads()).toHaveLength(2)
  })

  it('recovers missing prompts and attached files, respects run status and ignores internal activity', async () => {
    const t3 = path.join(root, 't3')
    const dir = t3Database(t3, [
      {
        id: 'one',
        folder: folder('site'),
        items: [
          { type: 'user_message', payload: { messageId: 'one-0', text: 'Question' } },
          { type: 'proposed_plan', payload: { markdown: 'Outline' } },
          { type: 'assistant_message', payload: { messageId: 'one-2', text: 'Answer' } },
        ],
      },
    ])
    const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'))
    db.exec(`
      DROP TABLE provider_session_runtime;
      ALTER TABLE orchestration_v2_projection_messages ADD payload_json TEXT;
      UPDATE orchestration_v2_projection_messages SET payload_json='{"role":"user","text":"Already shown"}';
      INSERT INTO orchestration_v2_projection_messages VALUES ('hidden','one','{"role":"user","text":"Tool","delegatedCompletion":{}}');
      CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT,run_id TEXT,status TEXT,completed_at TEXT);
      INSERT INTO orchestration_v2_projection_runs VALUES ('one','second','cancelled','2026-10-05');
    `)
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES ('lost','one',?)").run(
      JSON.stringify({
        role: 'user',
        text: 'Cancelled prompt',
        runId: 'second',
        createdAt: '2026-10-04',
        attachments: [
          { id: 'paper', mimeType: 'application/pdf' },
          { id: '../no', mimeType: 'image/png' },
        ],
      }),
    )
    db.close()
    writeFileSync(path.join(dir, 'attachments', 'paper.pdf'), 'paper')
    const { service: scanner, run } = await service({ t3 })
    await scanner.scan()
    await run('t3-code')
    const events = store.history('imported:t3-code:one').map((row) => row.event)
    const items = events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))
    expect(items.map((item) => item.text)).toEqual([
      'Question',
      'Outline',
      'Answer',
      'Cancelled prompt',
    ])
    expect(readFileSync(items[3]!.attachments![0]!, 'utf8')).toBe('paper')
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'turn.completed',
        status: 'interrupted',
        completedAt: Date.parse('2026-10-05'),
      }),
    )
  })
})

describe('importing chosen chats', () => {
  it('brings in only the chosen session of a folder that becomes a project', async () => {
    const site = folder('site')
    const { service: scanner, run } = await service({
      sessions: [session('chosen', site), session('left-out', site)],
    })
    await scanner.scan()

    await expect(run(['codex:chosen'])).resolves.toMatchObject({
      state: 'finished',
      done: 1,
      total: 1,
      imported: 1,
      failed: 0,
      projects: [site],
    })
    expect(store.project(site)).toBeDefined()
    expect(store.thread('external:codex:chosen')?.title).toBe('chosen')

    // The next scan must not bring in what was left unchosen.
    await history.refresh()
    expect(store.thread('external:codex:left-out')).toBeUndefined()

    // It stays listed, and can still be imported later.
    const { chats } = await scanner.scan()
    expect(chats.find(({ id }) => id === 'codex:chosen')?.imported).toBe(true)
    expect(chats.find(({ id }) => id === 'codex:left-out')?.imported).toBe(false)
    await expect(run(['codex:left-out'])).resolves.toMatchObject({ imported: 1, projects: [] })
    expect(store.thread('external:codex:left-out')).toBeDefined()
  })

  it('brings chosen chats in in the order they were sent', async () => {
    const site = folder('site')
    const { service: scanner, run } = await service({
      sessions: [
        { ...session('older', site), updatedAt: 3000 },
        { ...session('newer', site), updatedAt: 4000 },
      ],
    })
    await scanner.scan()
    await run(['codex:older', 'codex:newer'])
    const added = ['older', 'newer'].map((id) => store.history(`external:codex:${id}`)[0]!.seq)
    expect(added[0]).toBeLessThan(added[1]!)
  })

  it('names the most recently used chat it imported, for the way there', async () => {
    const site = folder('site')
    const { service: scanner, run } = await service({
      sessions: [
        { ...session('older', site), updatedAt: 2000 },
        { ...session('newest', site), updatedAt: 9000 },
        { ...session('middle', site), updatedAt: 5000 },
      ],
    })
    await scanner.scan()
    await expect(run(['codex:older', 'codex:newest', 'codex:middle'])).resolves.toMatchObject({
      thread: 'external:codex:newest',
    })
  })

  it('reads a transcript while importing, so a chat opens without its source', async () => {
    const site = folder('site')
    const { service: scanner, run } = await service({ sessions: [session('one', site)] })
    await scanner.scan()
    await run(['codex:one'])
    const texts = store
      .history('external:codex:one')
      .flatMap(({ event }) => (event.type === 'item.completed' ? [event.item.text] : []))
    expect(texts).toEqual(['Prompt', 'Reply'])
  })

  it('counts a transcript it cannot read as failed and leaves no empty chat', async () => {
    const site = folder('site')
    const { service: scanner, run } = await service({
      source: codexSource([session('good', site), session('bad', site)], {
        read: async (saved) => {
          if (saved.id === 'bad') throw new Error('corrupt')
          return transcript(saved.id)
        },
      }),
    })
    await scanner.scan()
    await expect(run(['codex:bad', 'codex:good'])).resolves.toMatchObject({
      done: 2,
      imported: 1,
      failed: 1,
      failedChats: [{ id: 'codex:bad', title: 'bad' }],
    })
    expect(store.thread('external:codex:bad')).toBeUndefined()
    expect(store.thread('external:codex:good')).toBeDefined()
  })

  it('keeps an existing chat when an import from an old scan cannot read it', async () => {
    const site = folder('site')
    // The chat exists, but nothing has read its saved session yet.
    store.addProviderThread('external:codex:one', 'codex', session('one', site))
    const { service: scanner, run } = await service({
      source: codexSource([session('one', site)], {
        read: async () => {
          throw new Error('locked')
        },
      }),
    })
    await scanner.scan()
    await expect(run(['codex:one'])).resolves.toMatchObject({ failed: 1 })
    expect(store.thread('external:codex:one')).toBeDefined()
  })

  it('still opens a chat it imported before after a retry while its source is locked', async () => {
    const site = folder('site')
    let readable = true
    const { service: scanner, run } = await service({
      source: codexSource([session('one', site)], {
        read: async (saved) => {
          if (!readable) throw new Error('locked')
          return transcript(saved.id)
        },
      }),
    })
    await scanner.scan()
    await expect(run(['codex:one'])).resolves.toMatchObject({ imported: 1 })

    // The same selection again, without a new scan, while the transcript is unreadable.
    readable = false
    await expect(run(['codex:one'])).resolves.toMatchObject({ failed: 0 })
    expect(store.thread('external:codex:one')).toBeDefined()
    // Opening reads what was imported, not the locked source again.
    await expect(history.load('external:codex:one')).resolves.toBe(false)
  })

  it('imports into an existing project without announcing a new one', async () => {
    const site = folder('site')
    store.addProject(site, 'My name for it')
    const t3 = path.join(root, 't3')
    t3Database(t3, [{ id: 'thread', folder: site }])
    const { service: scanner, run } = await service({ t3 })
    await scanner.scan()
    await expect(run(['t3-code:thread'])).resolves.toMatchObject({ imported: 1, projects: [] })
    expect(store.project(site)?.name).toBe('My name for it')
  })

  it('takes only ids from its own scan and one import at a time', async () => {
    const site = folder('site')
    const { service: scanner } = await service({
      sessions: [session('one', site), session('two', site)],
    })
    await scanner.scan()
    expect(() => scanner.start(['codex:/etc/passwd'])).toThrow('no longer listed')
    scanner.start(['codex:one'])
    expect(() => scanner.start(['codex:two'])).toThrow('already running')
  })

  it('says what a running import has done when a client asks again', async () => {
    const site = folder('site')
    const { service: scanner, run } = await service({ sessions: [session('one', site)] })
    await scanner.scan()
    await run(['codex:one'])
    await expect(scanner.scan()).resolves.toMatchObject({
      job: { state: 'finished', imported: 1 },
    })
  })

  it('imports nothing twice', async () => {
    const site = folder('site')
    const t3 = path.join(root, 't3')
    t3Database(t3, [{ id: 'thread', folder: site }])
    const { service: scanner, run } = await service({ t3 })
    await scanner.scan()
    await run(['t3-code:thread'])
    const id = importedThreadId('t3-code', 'thread')
    const original = store.history(id)
    store.clearThreadHandover(id)
    await run(['t3-code:thread'])
    expect(store.history(id)).toEqual(original)
    expect(store.threadNeedsHandover(id)).toBe(false)

    store.saveRestoreUndo(id, 0, 'checkpoint')
    expect(store.history(id)).toEqual([])
    await scanner.scan()
    expect(() => scanner.start(['t3-code:thread'])).toThrow('no longer listed')
  })
})

describe('OpenCode chats', () => {
  it('resumes the saved session rather than carrying a copy', async () => {
    const site = folder('site')
    const opencode = folder('opencode')
    const db = new DatabaseSync(path.join(opencode, 'opencode.db'))
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
        time_created INTEGER NOT NULL, data TEXT NOT NULL);
    `)
    db.prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
      'ses_one',
      site,
      'Fix the footer',
    )
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, 1000, ?)').run(
      'm1',
      'ses_one',
      'user',
      1,
      JSON.stringify({ text: 'Fix the footer' }),
    )
    db.close()

    const { service: scanner, run } = await service({ opencode })
    const { chats, sources } = await scanner.scan()
    expect(sources).toContainEqual({
      id: 'opencode',
      name: 'OpenCode',
      provider: 'opencode',
      state: 'ready',
    })
    expect(chats).toEqual([
      expect.objectContaining({ id: 'opencode:ses_one', continuation: 'session' }),
    ])
    await run(['opencode:ses_one'])
    const id = importedThreadId('opencode', 'ses_one')
    expect(store.thread(id)).toMatchObject({ provider: 'opencode', providerSessionId: 'ses_one' })
    expect(store.threadNeedsHandover(id)).toBe(false)
  })

  it('files a folder saved with forward slashes under the spelling the other apps use', async () => {
    const site = folder('site')
    const opencode = folder('opencode')
    const db = new DatabaseSync(path.join(opencode, 'opencode.db'))
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
        time_created INTEGER NOT NULL, data TEXT NOT NULL);
    `)
    // What OpenCode writes on Windows; elsewhere this is the folder unchanged.
    db.prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, 1000, 2000, NULL)').run(
      'ses_one',
      site.replaceAll('\\', '/'),
      'Fix the footer',
    )
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, 1000, ?)').run(
      'm1',
      'ses_one',
      'user',
      1,
      JSON.stringify({ text: 'Fix the footer' }),
    )
    db.close()

    const { service: scanner, run } = await service({
      opencode,
      sessions: [session('one', site, 'Hero spacing')],
    })
    const scan = await scanner.scan()
    expect(scan.chats.map(({ folder: saved }) => saved)).toEqual([site, site])
    expect(scan.folders.map(({ path: saved }) => saved)).toEqual([site])
    const job = await run(['opencode:ses_one', 'codex:one'])
    expect(job.projects).toEqual([site])
    expect(store.projects().map(({ path: saved }) => saved)).toEqual([site])
  })
})

describe('saved folder spelling', () => {
  it.runIf(process.platform === 'win32')(
    'lists a Codex session saved under the long-path prefix in its folder',
    async () => {
      const site = folder('site')
      const sessions = [session('one', site), session('two', `\\\\?\\${site}`)]
      const { service: scanner, run } = await service({ sessions })
      const scan = await scanner.scan()
      expect(scan.folders.map(({ path: saved }) => saved)).toEqual([site])
      const job = await run(['codex:one', 'codex:two'])
      expect(job.projects).toEqual([site])
      // Later work in Codex reaches the chat: its scan finds the project under that spelling.
      sessions[1] = { ...sessions[1]!, title: 'Renamed in Codex', revision: '2' }
      await history.refresh()
      expect(store.thread('external:codex:two')?.title).toBe('Renamed in Codex')
    },
  )

  it.runIf(process.platform === 'win32')(
    'keeps reaching a long-path chat whose folder is gone',
    async () => {
      // Gone folders have no file identity, so only the spelling can match them.
      const gone = path.join(root, 'gone')
      const sessions = [session('two', `\\\\?\\${gone}`)]
      const { service: scanner, run } = await service({ sessions })
      await scanner.scan()
      const job = await run(['codex:two'])
      expect(job.projects).toEqual([gone])
      sessions[0] = { ...sessions[0]!, title: 'Renamed in Codex', revision: '2' }
      await history.refresh()
      expect(store.thread('external:codex:two')?.title).toBe('Renamed in Codex')
    },
  )

  it.runIf(process.platform === 'win32')(
    'finds a project an earlier build saved with slashes once its folder is gone',
    () => {
      const gone = path.join(root, 'gone')
      store.addProject(gone.replaceAll('\\', '/'))
      expect(new ProjectFolders(store).project(gone)).toBe(gone.replaceAll('\\', '/'))
      expect(new ProjectFolders(store).project(path.join(root, 'other'))).toBeUndefined()
    },
  )

  it.runIf(process.platform === 'win32')(
    'files one folder once across drive case and a trailing separator',
    async () => {
      const site = folder('site')
      const lower = `${site[0]!.toLowerCase()}${site.slice(1)}\\`
      const { service: scanner, run } = await service({
        sessions: [session('one', site), session('two', lower)],
      })
      const scan = await scanner.scan()
      expect(scan.folders.map(({ path: saved }) => saved)).toEqual([site])
      expect(new Set(scan.chats.map(({ folder: saved }) => saved))).toEqual(new Set([site]))
      const job = await run(['codex:one', 'codex:two'])
      expect(job.projects).toEqual([site])
    },
  )

  it.runIf(process.platform === 'win32')(
    'continues a T3 Code chat on its Codex session when only the drive case differs',
    async () => {
      const site = folder('site')
      const t3 = path.join(root, 't3')
      t3Database(t3, [{ id: 'thread', folder: site, native: 'native-1' }])
      const lower = `${site[0]!.toLowerCase()}${site.slice(1)}`
      const { service: scanner } = await service({ sessions: [session('native-1', lower)], t3 })
      const { chats } = await scanner.scan()
      expect(chats).toEqual([
        expect.objectContaining({ id: 't3-code:thread', continuation: 'session' }),
      ])
    },
  )

  it('gives each folder one spelling on Windows and leaves it alone elsewhere', () => {
    expect(savedFolder('\\\\?\\E:\\work\\site', 'win32')).toBe('E:\\work\\site')
    expect(savedFolder('\\\\?\\UNC\\server\\share\\site', 'win32')).toBe('\\\\server\\share\\site')
    expect(savedFolder('E:/work/site', 'win32')).toBe('E:\\work\\site')
    expect(savedFolder('E:\\work\\site', 'win32')).toBe('E:\\work\\site')
    expect(savedFolder('e:\\work\\site\\', 'win32')).toBe('E:\\work\\site')
    expect(savedFolder('e:\\', 'win32')).toBe('E:\\')
    expect(savedFolder('\\\\server\\share\\', 'win32')).toBe('\\\\server\\share\\')
    expect(savedFolder('/work/site', 'darwin')).toBe('/work/site')
    expect(savedFolder('/work/site/', 'darwin')).toBe('/work/site/')
  })
})

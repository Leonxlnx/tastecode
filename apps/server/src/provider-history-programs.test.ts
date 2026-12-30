import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexHistorySource } from '@harness/adapter-codex'
import type { ProviderHistorySession, ProviderHistorySource } from '@harness/contracts'
import { ChatImportService } from './chat-import.js'
import { ProviderHistory } from './provider-history.js'
import { Store } from './store.js'

/** Sessions a program ran through Codex: they are offered to be brought in, and no chats. */

const HOUR = 60 * 60_000
const START = Date.parse('2026-12-01T10:00:00.000Z')
const chat = (id: string) => `external:codex:${id}`

let root: string
let project: string
let store: Store
let told: string[][]
const closing: Array<() => unknown> = []

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'program-sessions-'))
  project = path.join(root, 'site')
  mkdirSync(project)
  mkdirSync(path.join(root, 'codex', 'sessions'), { recursive: true })
  store = new Store(path.join(root, 'chats.db'))
  store.addProject(project)
  told = []
})
afterEach(async () => {
  vi.restoreAllMocks()
  await quit()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function quit(): Promise<void> {
  for (const close of closing.splice(0).toReversed()) await close()
  store.close()
}
/** The app is closed and started again; `between`: what happens to its data meanwhile. */
async function restart(between?: (data: DatabaseSync) => void): Promise<void> {
  await quit()
  if (between) {
    const data = new DatabaseSync(path.join(root, 'chats.db'))
    between(data)
    data.close()
  }
  store = new Store(path.join(root, 'chats.db'))
}

const fileOf = (id: string) =>
  path.join(root, 'codex', 'sessions', `rollout-2026-12-01T10-00-00-${id}.jsonl`)

type Saved = { source?: string | null; hour?: number; folder?: string }

/** One saved session with one turn, as Codex writes it. `hour`: when it was, after the first. */
function save(id: string, { source = 'exec', hour = 0, folder = project }: Saved = {}): void {
  const from = START + hour * HOUR
  const at = (second: number) => new Date(from + second * 1000).toISOString()
  const record = (second: number, type: string, payload: object) =>
    `${JSON.stringify({ timestamp: at(second), type, payload })}\n`
  const text = [
    record(0, 'session_meta', {
      id,
      cwd: folder,
      title: `Review ${id}`,
      timestamp: at(0),
      ...(source === null ? {} : { source }),
    }),
    record(1, 'event_msg', { type: 'task_started', turn_id: `${id}-1` }),
    record(2, 'event_msg', { type: 'user_message', message: `Do ${id}` }),
    record(3, 'event_msg', { type: 'agent_message', message: `Did ${id}` }),
    record(4, 'event_msg', { type: 'task_complete', turn_id: `${id}-1` }),
  ].join('')
  writeFileSync(fileOf(id), text)
  dated(fileOf(id), from + 5000)
}
/** The time of a real file is finer than a millisecond. */
const dated = (file: string, at: number) => utimesSync(file, new Date(), (at + 0.25) / 1000)
/** Somebody, or a program, went on in it `hour` hours after the first one. */
function goOn(id: string, hour: number): void {
  const at = START + hour * HOUR
  const message = { type: 'agent_message', message: 'More' }
  const timestamp = new Date(at).toISOString()
  appendFileSync(
    fileOf(id),
    `${JSON.stringify({ timestamp, type: 'event_msg', payload: message })}\n`,
  )
  dated(fileOf(id), at)
}
/** As Codex does with one that nobody wrote to for a week. */
function pack(id: string): void {
  writeFileSync(`${fileOf(id)}.zst`, zstdCompressSync(readFileSync(fileOf(id))))
  dated(`${fileOf(id)}.zst`, START + 5000)
  rmSync(fileOf(id))
}

type Hooks = Partial<ConstructorParameters<typeof ProviderHistory>[2]>

/** The app, from its start on. */
function app(hooks: Hooks = {}, source: ProviderHistorySource = codex()): ProviderHistory {
  const history = new ProviderHistory(store, [{ provider: 'codex', history: source }], {
    isBusy: () => false,
    changed: (threadIds) => void told.push(threadIds),
    log: () => undefined,
    ...hooks,
  })
  closing.push(() => history.close())
  return history
}
const codex = () => createCodexHistorySource({ codexHome: path.join(root, 'codex') })
/** A build from before the rule: its source says nothing of programs. */
function older(): ProviderHistory {
  const source = codex()
  const list = source.list.bind(source)
  source.list = async () =>
    (await list()).map((session) => {
      const { startedByProgram: _, ...known } = session as typeof session & {
        startedByProgram?: true
      }
      return known
    })
  return app({}, source)
}
const chats = () =>
  store
    .threads(project)
    .map(({ id }) => id.replace('external:codex:', ''))
    .sort()
const offered = (history: ProviderHistory) =>
  history
    .savedSessions('codex')!
    .flatMap(({ session, imported }) => (imported ? [] : [session.id]))
    .sort()
const importer = (history: ProviderHistory) => {
  let done!: () => void
  const finished = new Promise<void>((resolve) => (done = resolve))
  const service = new ChatImportService({
    store,
    history: async () => history,
    providerNames: new Map([['codex', 'Codex']]),
    readers: [],
    changed: () => undefined,
    progress: (job) => (job.state === 'finished' ? done() : undefined),
    log: () => undefined,
  })
  closing.push(() => service.close())
  return async (...ids: string[]) => {
    await service.scan()
    service.start(ids.map((id) => `codex:${id}`))
    await finished
  }
}
/** The next scan of this start, and those of the next one, change nothing any more. */
async function staysAs(expected: string[], history: ProviderHistory): Promise<void> {
  told = []
  await history.refresh()
  expect(chats()).toEqual(expected)
  await restart()
  const next = app()
  await next.refresh()
  await next.refresh()
  expect(chats()).toEqual(expected)
  expect(told).toEqual([])
}

describe('a session that a program started', () => {
  it('is no chat, and is offered to be brought in', async () => {
    save('run')
    save('packed')
    pack('packed')
    save('terminal', { source: 'cli' })
    save('app', { source: 'vscode' })
    save('unknown', { source: null })
    const history = app()
    await history.refresh()
    expect(chats()).toEqual(['app', 'terminal', 'unknown'])
    expect(offered(history)).toEqual(['packed', 'run'])
    await staysAs(['app', 'terminal', 'unknown'], history)
  })

  it('stays out when it goes on, and hides nothing that a person began before it', async () => {
    save('run', { hour: 5 })
    const history = app()
    await history.refresh()
    // Written while the app was closed, and older than what the program did.
    save('person', { source: 'cli', hour: 1 })
    goOn('run', 7)
    await restart()
    const next = app()
    await next.refresh()
    expect(chats()).toEqual(['person'])
    expect(offered(next)).toEqual(['run'])
  })

  it('stays out when an import had missed it and it goes on', async () => {
    store.saveProviderHistory('codex', chat('run'), {
      id: 'run',
      workspacePath: project,
      title: 'Review run',
      createdAt: START,
      updatedAt: START,
      revision: 'old',
      missedByImport: true,
    } as ProviderHistorySession)
    save('run', { hour: 3 })
    const history = app()
    await history.refresh()
    expect(chats()).toEqual([])
    expect(offered(history)).toEqual(['run'])
  })

  it('is left out and offered when others of its folder are brought in', async () => {
    const folder = path.join(root, 'shop')
    mkdirSync(folder)
    save('run', { folder })
    save('wanted', { source: 'cli', folder })
    const history = app()
    await history.refresh()
    await importer(history)('wanted')
    await history.refresh()
    expect(store.threads(folder).map(({ id }) => id)).toEqual([chat('wanted')])
    await restart()
    const next = app()
    await next.refresh()
    expect(offered(next)).toEqual(['run'])
    await importer(next)('run')
    await next.refresh()
    expect(store.thread(chat('run'))).toBeDefined()
  })
})

describe('one that an older build made a chat', () => {
  it('leaves the list at the next scan, and can be brought in', async () => {
    save('run')
    save('packed')
    pack('packed')
    save('person', { source: 'cli' })
    await older().refresh()
    expect(chats()).toEqual(['packed', 'person', 'run'])

    told = []
    const history = app()
    await history.refresh()
    expect(chats()).toEqual(['person'])
    expect(store.sidebarThreads().map(({ id }) => id)).toEqual([chat('person')])
    expect(told.map((ids) => ids.toSorted())).toEqual([[chat('packed'), chat('run')]])
    expect(offered(history)).toEqual(['packed', 'run'])
    await staysAs(['person'], history)

    const last = app()
    await last.refresh()
    await importer(last)('packed')
    expect(chats()).toEqual(['packed', 'person'])
    expect(store.hasImportedHistory(chat('packed'))).toBe(true)
    await staysAs(['packed', 'person'], last)
  })

  it('hides nothing that a person began before it, here and in that older build', async () => {
    save('run', { hour: 5 })
    await older().refresh()
    const history = app()
    await history.refresh()
    expect(chats()).toEqual([])
    // Found late, as Codex had it packed. A session that an import left out says that what is
    // older in its project was left out too; this one was not.
    save('first', { source: 'cli', hour: 1 })
    await history.refresh()
    expect(chats()).toEqual(['first'])
    save('next', { source: 'cli', hour: 2 })
    await restart()
    await app().refresh()
    expect(chats()).toEqual(['first', 'next'])
    save('last', { source: 'cli', hour: 3 })
    await restart()
    await older().refresh()
    expect(chats()).toEqual(['first', 'last', 'next', 'run'])
  })

  it('leaves it also when only its age set it aside', async () => {
    save('aged')
    await older().refresh()
    expect(store.settleInactiveThread(chat('aged'), Date.now())).toBeDefined()
    await app().refresh()
    expect(chats()).toEqual([])
  })

  const used: Array<[string, (id: string, build: ProviderHistory) => unknown]> = [
    [
      'got a message',
      (id) =>
        store.append(id, {
          type: 'turn.started',
          turn: { id: 'mine', threadId: id, status: 'running', createdAt: START + HOUR },
        }),
    ],
    ['was opened', (id, build) => build.load(id)],
    ['is pinned', (id) => store.setThreadPinned(id, true)],
    ['was renamed', (id) => store.renameThread(id, 'Mine')],
    ['was archived by hand', (id) => store.settleThread(id, 'manual')],
    ['is snoozed', (id) => store.snoozeThread(id, Date.now() + HOUR)],
    [
      'was snoozed before',
      (id) => {
        store.snoozeThread(id, START)
        store.wakeSnoozedThread(id, START)
        store.markThreadRead(id)
      },
    ],
    [
      'was taken back from the archive',
      (id) => {
        store.settleThread(id, 'manual')
        store.activateThread(id)
      },
    ],
    ['is kept active', (id) => store.setThreadKeepActive(id, true)],
    ['was closed by hand', (id) => store.closeThread(id)],
    [
      'has a message waiting',
      (id) =>
        store.enqueueQueuedTurn({
          id: 'waiting',
          threadId: id,
          text: 'Then this',
          attachments: [],
          options: {},
          createdAt: START,
        }),
    ],
    ['has a model of its own', (id) => store.setThreadSettings(id, { model: 'gpt-6-luna' })],
    ['has an access level of its own', (id) => store.setThreadApproval(id, 'full')],
    [
      'answers its own questions',
      (id) => store.setThreadQuestions(id, { ask: false, waitMinutes: 5 }),
    ],
    ['moves to another account', (id) => store.setNextAccount(id, 'work' as never)],
  ]
  it.each(used)('stays when it %s', async (_, use) => {
    save('run')
    const build = older()
    await build.refresh()
    await use(chat('run'), build)
    await restart()
    const history = app()
    await history.refresh()
    expect(chats()).toEqual(['run'])
    await staysAs(['run'], history)
  })

  const undone: Array<[string, (id: string) => unknown, (id: string) => unknown]> = [
    [
      'its pin is taken off',
      (id) => store.setThreadPinned(id, true),
      (id) => store.setThreadPinned(id, false),
    ],
    [
      'it is no longer kept active',
      (id) => store.setThreadKeepActive(id, true),
      (id) => store.setThreadKeepActive(id, false),
    ],
    [
      'it gets its first name back',
      (id) => store.renameThread(id, 'Mine'),
      (id) => store.renameThread(id, 'Review run'),
    ],
  ]
  const either = ['as it was', 'gone on with'] as const
  it.each(either.flatMap((state) => undone.map((one) => [state, ...one] as const)))(
    'stays once a scan kept it (%s), also when %s',
    async (state, _, use, undo) => {
      const wentOn = state === 'gone on with'
      save('run')
      await older().refresh()
      use(chat('run'))
      if (wentOn) goOn('run', 1)
      await restart()
      told = []
      const history = app()
      await history.refresh()
      // Keeping it is no news of the chat.
      expect(told).toEqual(wentOn ? [[chat('run')]] : [])
      undo(chat('run'))
      await staysAs(['run'], history)
    },
  )

  it('stays when it was opened and what it said was cleaned up', async () => {
    save('run')
    const build = older()
    await build.refresh()
    await build.load(chat('run'))
    await restart((data) => data.exec('DELETE FROM events'))
    await app().refresh()
    expect(chats()).toEqual(['run'])
  })

  it('stays when it works in a checkout of its own', async () => {
    save('run')
    await older().refresh()
    await restart((data) =>
      data.exec("UPDATE threads SET worktree_path = '/checkout', worktree_branch = 'mine'"),
    )
    const history = app()
    await history.refresh()
    expect(chats()).toEqual(['run'])
    await staysAs(['run'], history)
  })

  it.each(['isBusy', 'awaitsTurn', 'worksInBackground'] as const)(
    'stays while the app is at work in it (%s)',
    async (hook) => {
      save('run')
      await older().refresh()
      let working = true
      const history = app({ [hook]: () => working })
      await history.refresh()
      expect(chats()).toEqual(['run'])
      // That was no person's doing.
      working = false
      await history.refresh()
      expect(chats()).toEqual([])
    },
  )

  it('goes when a message waited in it and was taken back', async () => {
    save('run')
    await older().refresh()
    const waiting = { id: 'waiting', threadId: chat('run'), text: 'Then this', createdAt: START }
    store.enqueueQueuedTurn({ ...waiting, attachments: [], options: {} })
    const history = app()
    await history.refresh()
    expect(chats()).toEqual(['run'])
    expect(store.deleteQueuedTurn(chat('run'), 'waiting')).toBe(true)
    await history.refresh()
    expect(chats()).toEqual([])
  })

  it('stays when somebody opens it while the first scan runs', async () => {
    save('run')
    await older().refresh()
    const history = app()
    const scanned = history.scanned('codex', chat('run'))
    await history.refresh()
    await scanned
    await history.load(chat('run'))
    expect(chats()).toEqual(['run'])
    await staysAs(['run'], history)
  })

  it('stays until it can be removed, and holds up no other chat', async () => {
    save('run')
    save('second-run')
    await older().refresh()
    save('person', { source: 'cli' })
    await restart((data) =>
      data.exec(
        `CREATE TRIGGER held BEFORE DELETE ON threads WHEN OLD.id = '${chat('second-run')}'
         BEGIN SELECT RAISE(ABORT, 'disk'); END`,
      ),
    )
    told = []
    const history = app()
    await history.refresh()
    // None of them is half removed, and what was new is there and announced.
    expect(chats()).toEqual(['person', 'run', 'second-run'])
    expect(store.sidebarThreads()).toHaveLength(3)
    expect(told).toEqual([[chat('person')]])
    expect(offered(history)).toEqual([])
    save('later', { source: 'cli', hour: 1 })
    await history.refresh()
    expect(chats()).toEqual(['later', 'person', 'run', 'second-run'])

    const data = new DatabaseSync(path.join(root, 'chats.db'))
    data.exec('DROP TRIGGER held')
    data.close()
    await history.refresh()
    expect(chats()).toEqual(['later', 'person'])
    expect(offered(history)).toEqual(['run', 'second-run'])
    expect(told.map((ids) => ids.toSorted())).toEqual([
      [chat('person')],
      [chat('later')],
      [chat('run'), chat('second-run')],
    ])
    await staysAs(['later', 'person'], history)
  })

  it(
    'goes for hundreds at once with one announcement and one write',
    { timeout: 60_000 },
    async () => {
      for (let index = 0; index < 300; index += 1) save(`run-${index}`)
      save('person', { source: 'cli' })
      await older().refresh()
      expect(chats()).toHaveLength(301)

      told = []
      const history = app()
      const deleteThread = vi.spyOn(store, 'deleteThread')
      const beginThreadDelete = vi.spyOn(store, 'beginThreadDelete')
      const unlistThreads = vi.spyOn(store, 'unlistThreads')
      await history.refresh()
      expect(chats()).toEqual(['person'])
      expect(told).toHaveLength(1)
      expect(told[0]).toHaveLength(300)
      expect(unlistThreads).toHaveBeenCalledTimes(1)
      // Each of these looks through what all chats said.
      expect(deleteThread).not.toHaveBeenCalled()
      expect(beginThreadDelete).not.toHaveBeenCalled()
      expect(offered(history)).toHaveLength(300)
      await staysAs(['person'], history)
    },
  )
})

describe('one that a person chose in an import', () => {
  it('stays, also when it goes on', async () => {
    save('run')
    const history = app()
    await history.refresh()
    await importer(history)('run')
    expect(chats()).toEqual(['run'])
    await staysAs(['run'], history)

    goOn('run', 4)
    await restart()
    const next = app()
    await next.refresh()
    expect(chats()).toEqual(['run'])
    await staysAs(['run'], next)
  })

  it('stays when an older build brought it in', async () => {
    const folder = path.join(root, 'shop')
    mkdirSync(folder)
    save('run', { folder })
    const build = older()
    await build.refresh()
    await importer(build)('run')
    await app().refresh()
    expect(store.thread(chat('run'))).toBeDefined()
  })

  it('stays before it was read', async () => {
    save('run')
    const history = app()
    await history.refresh()
    const [saved] = history.savedSessions('codex')!
    history.adopt('codex', saved!.session, project)
    // A scan, or the end of the app, can come between that and its first read.
    await history.refresh()
    await restart()
    const next = app()
    await next.refresh()
    expect(chats()).toEqual(['run'])
    goOn('run', 2)
    await next.refresh()
    await staysAs(['run'], next)
  })

  it('stays when an import finds the chat a scan had made', async () => {
    save('run')
    const build = older()
    await build.refresh()
    const [saved] = build.savedSessions('codex')!
    // An import dates some chats by their last message, which is before the end of the session.
    store.setThreadLastActive(chat('run'), START)
    expect(build.adopt('codex', saved!.session, project).created).toBe(false)
    expect(store.thread(chat('run'))?.lastActiveAt).toBe(START)
    await restart()
    await app().refresh()
    expect(chats()).toEqual(['run'])
  })
})

describe('a chat of the app itself', () => {
  it('stays whatever its session says', async () => {
    save('own', { source: 'vscode' })
    // It went on with a session that a program had begun.
    save('taken-up')
    for (const id of ['own', 'taken-up'])
      store.addThread({
        id: `chat-${id}`,
        provider: 'codex',
        providerSessionId: id,
        projectPath: project,
        title: `Chat ${id}`,
      })
    const history = app()
    await history.refresh()
    expect(chats()).toEqual(['chat-own', 'chat-taken-up'])
    // What another app adds to the session comes into the chat, as before.
    expect(history.hasCopy('chat-taken-up')).toBe(true)
    expect(offered(history)).toEqual([])
    await staysAs(['chat-own', 'chat-taken-up'], history)
  })
})

describe('going back to an older build', () => {
  it('shows what that build showed, and the way forward tidies again', async () => {
    save('run')
    save('chosen')
    save('person', { source: 'cli' })
    const history = app()
    await history.refresh()
    await importer(history)('chosen')
    expect(chats()).toEqual(['chosen', 'person'])

    save('missed', { source: 'cli', hour: -2 })
    await restart()
    const back = older()
    await back.refresh()
    await back.refresh()
    expect(chats()).toEqual(['chosen', 'missed', 'person', 'run'])
    goOn('chosen', 6)
    await back.refresh()

    await restart()
    await app().refresh()
    expect(chats()).toEqual(['chosen', 'missed', 'person'])
  })
})

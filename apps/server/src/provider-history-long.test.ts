import { once } from 'node:events'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCodexHistorySource, type CodexHistoryOptions } from '@harness/adapter-codex'
import type { DomainEvent } from '@harness/contracts'
import { ProviderHistory } from './provider-history.js'
import { orderProviderHistory } from './provider-history-order.js'
import { noLocalHistory, Store } from './store.js'

// Vite does not know the module, so it is loaded the way Node does.
const { DatabaseSync, StatementSync } = createRequire(import.meta.url)(
  'node:sqlite',
) as typeof import('node:sqlite')

const CHAT = 'external:codex:long'
const PROJECT = path.resolve('/project')
const BIG = 'x'.repeat(10_000)
const cleanUps: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0).toReversed()) await cleanUp()
})

let clock = Date.parse('2026-12-01T10:00:00.000Z')
const record = (type: string, payload: unknown) => {
  clock += 1000
  return { timestamp: new Date(clock).toISOString(), type, payload }
}
const event = (payload: unknown) => record('event_msg', payload)
const said = (message: string) => event({ type: 'agent_message', message })
const end = (turn_id: string) => event({ type: 'task_complete', turn_id })
const turn = (id: string, { prompt = `Do ${id}`, answer = `${id} done`, ends = true } = {}) => [
  event({ type: 'task_started', turn_id: id }),
  event({ type: 'user_message', message: prompt }),
  said(answer),
  ...(ends ? [end(id)] : []),
]
const lines = (records: unknown[]) => records.map((one) => `${JSON.stringify(one)}\n`).join('')
const meta = () => record('session_meta', { id: 'long', cwd: PROJECT, timestamp: clock })

/** A saved session of any size counts as a long one, unless `options` say otherwise. */
async function session(options: Omit<CodexHistoryOptions, 'codexHome'> = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'long-history-'))
  cleanUps.push(() => rm(home, { recursive: true, force: true }))
  const folder = path.join(home, 'sessions', '2026', '12', '01')
  await mkdir(folder, { recursive: true })
  const database = path.join(home, 'chats.db')
  let store = new Store(database)
  cleanUps.push(() => store.close())
  store.addProject(PROJECT)
  const start = (more = options) => {
    const source = createCodexHistorySource({ codexHome: home, longSessionBytes: 0, ...more })
    const readOn = source.readOn!.bind(source)
    source.readOn = async (session, asked) => {
      if (!asked?.since) begun += 1
      parts += 1
      if (parts === endless) await once(asked!.signal!, 'abort')
      const read = readOn(session, asked)
      atPart(parts)
      if ((await read).until === undefined) await atEnd()
      return read
    }
    const history = new ProviderHistory(store, [{ provider: 'codex', history: source }], {
      isBusy: () => busy(),
      changed: () => undefined,
      log: () => undefined,
    })
    cleanUps.push(() => history.close())
    return history
  }
  let busy = () => false
  /** How often the session was read from its beginning. */
  let begun = 0
  let parts = 0
  let atPart: (part: number) => void = () => undefined
  /** While the last part is read. */
  let atEnd: () => unknown = () => undefined
  /** The part that takes so long that nobody sees its end. */
  let endless = 0
  let history = start()
  const file = (hour: number) => path.join(folder, `rollout-2026-12-01T${hour}-00-00-long.jsonl`)
  const shown = (id = CHAT) =>
    orderProviderHistory(store.history(id)).flatMap(({ event }) =>
      event.type === 'item.completed' ? [(event.item.text ?? '').replace(/ x+$/, '')] : [],
    )
  /** A turn begins here after so many looks at whether the chat is busy, and ends. */
  const interrupted = async (looks: number) => {
    busy = () => (looks -= 1) < 0
    await history.refresh()
    await history.load(CHAT)
    busy = () => false
    return looks < 0
  }
  return {
    first: file(10),
    second: file(12),
    get store() {
      return store
    },
    shown,
    get parts() {
      return parts
    },
    get begun() {
      return begun
    },
    async read(id = CHAT) {
      await history.refresh()
      await history.load(id)
      return shown(id)
    },
    restart: (more = options) => (history = start(more)),
    interrupted,
    get history() {
      return history
    },
    set busy(value: boolean) {
      busy = () => value
    },
    set atEnd(does: () => unknown) {
      atEnd = does
    },
    set endless(part: number) {
      endless = part
    },
    get parts() {
      return parts
    },
    /** The same, and then the app ends. */
    async cutShort(looks: number) {
      await interrupted(looks)
      history = start()
    },
    /** The app closes while it reads this part. Resolves how many it had begun by the end. */
    async closed(during: number) {
      await history.refresh()
      const loading = new Promise<unknown>((resolve) => {
        atPart = (part) => {
          if (part === during) resolve(history.close())
        }
      })
      // Refused, so that nothing begins behind it while the app closes.
      await Promise.all([expect(history.load(CHAT)).rejects.toThrow('aborted'), loading])
      atPart = () => undefined
      const begunParts = parts
      history = start()
      return begunParts
    },
    /** What another build does with the database in between. */
    async elsewhere(change: (db: InstanceType<typeof DatabaseSync>) => void) {
      await history.close()
      store.close()
      const db = new DatabaseSync(database)
      change(db)
      db.close()
      store = new Store(database)
      history = start()
    },
    adopt() {
      const [saved] = history.savedSessions('codex')!
      history.adopt('codex', saved!.session, PROJECT)
    },
  }
}

/**
 * Counts how often the stores made from now on look into a row, whose whole text is read and
 * taken apart for that, and how many rows statements return.
 */
function countLooks() {
  let looks = 0
  let rows = 0
  const all = StatementSync.prototype.all
  const returned = vi.spyOn(StatementSync.prototype, 'all')
  cleanUps.push(() => returned.mockRestore())
  returned.mockImplementation(function (this: InstanceType<typeof StatementSync>, ...asked) {
    const found = all.apply(this, asked as never)
    rows += found.length
    return found
  } as typeof all)
  const exec = DatabaseSync.prototype.exec
  const spy = vi.spyOn(DatabaseSync.prototype, 'exec')
  cleanUps.push(() => spy.mockRestore())
  spy.mockImplementation(function (this: InstanceType<typeof DatabaseSync>, sql) {
    if (sql.includes('journal_mode'))
      this.function(
        'json_extract',
        { deterministic: true, varargs: true },
        (text: unknown, path: unknown) => {
          looks += 1
          let value: unknown = JSON.parse(String(text))
          for (const name of String(path).split('.').slice(1))
            value = (value as Record<string, unknown> | undefined)?.[name]
          return typeof value === 'string' || typeof value === 'number' ? value : null
        },
      )
    return exec.call(this, sql)
  })
  return async (during: () => Promise<unknown>) => {
    looks = rows = 0
    await during()
    return { looks, rows }
  }
}

/** A turn the app ran itself, under this id. */
function runHere(store: Store, id: string, prompt: string) {
  const createdAt = clock + 1000
  const events: DomainEvent[] = [
    { type: 'turn.started', turn: { id, threadId: CHAT, status: 'running', createdAt } },
    {
      type: 'item.completed',
      item: {
        id: `${id}-prompt`,
        turnId: id,
        type: 'message',
        role: 'user',
        status: 'completed',
        text: prompt,
        createdAt,
      },
    },
    { type: 'turn.completed', turnId: id, status: 'completed', completedAt: createdAt + 3000 },
  ]
  for (const one of events) store.append(CHAT, one)
}

describe('a chat whose saved session is too long to be read whole', () => {
  it('keeps older turns that were found after newer ones', async () => {
    const { first, second, read } = await session()
    const older = lines([meta(), ...turn('A1'), ...turn('A2')])
    await writeFile(second, lines([meta(), ...turn('B1')]))
    // An older build only read the newest file of a session.
    expect(await read()).toEqual(['Do B1', 'B1 done'])
    await writeFile(first, older)
    const all = ['Do A1', 'A1 done', 'Do A2', 'A2 done', 'Do B1', 'B1 done']
    expect(await read()).toEqual(all)
    await appendFile(second, lines(turn('B2')))
    expect(await read()).toEqual([...all, 'Do B2', 'B2 done'])
  })

  it('takes a turn that says what the app said just before it as one from elsewhere', async () => {
    const { first, store, read } = await session()
    await writeFile(first, lines([meta(), ...turn('T1')]))
    await read()
    runHere(store, 'L', 'continue')
    await appendFile(first, lines(turn('L', { prompt: 'continue' })))
    await read()
    await appendFile(first, lines(turn('T2', { ends: false })))
    await read()
    await appendFile(
      first,
      lines([end('T2'), ...turn('T3', { prompt: 'continue', answer: 'T3 begins', ends: false })]),
    )
    await read()
    await appendFile(first, lines([said('T3 result'), end('T3')]))
    const shown = ['Do T1', 'T1 done', 'continue', 'Do T2', 'T2 done']
    expect(await read()).toEqual([...shown, 'continue', 'T3 begins', 'T3 result'])
    // Also when it is read for the first time from a mark that comes after the app's turn.
    await appendFile(first, lines(turn('T4', { prompt: 'continue' })))
    expect((await read()).slice(-2)).toEqual(['continue', 'T4 done'])
  })

  it('gets all that was written since the last read, however much that is', async () => {
    const { first, store, read } = await session({ heldCharacters: 60_000 })
    await writeFile(first, lines([meta(), ...turn('T1')]))
    await read()
    const many = Array.from({ length: 30 }, (_, at) => `U${at}`)
    await appendFile(first, lines(many.flatMap((id) => turn(id, { answer: `${id} done ${BIG}` }))))
    const all = ['T1', ...many].flatMap((id) => [`Do ${id}`, `${id} done`])
    expect(await read()).toEqual(all)
    // And one that was never read before arrives as whole.
    store.deleteThread(CHAT)
    const other = await session({ heldCharacters: 60_000 })
    await writeFile(
      other.first,
      lines([meta(), ...many.flatMap((id) => turn(id, { answer: `${id} done ${BIG}` }))]),
    )
    expect(await other.read()).toEqual(all.slice(2))
  })

  it('goes on where a first read of several parts was cut short', async () => {
    const { first, read, cutShort, shown } = await session({ heldCharacters: 60_000 })
    const many = Array.from({ length: 30 }, (_, at) => `U${at}`)
    await writeFile(
      first,
      lines([meta(), ...many.flatMap((id) => turn(id, { answer: `${id} done ${BIG}` }))]),
    )
    await cutShort(12)
    const before = shown()
    expect(before.length).toBeGreaterThan(4)
    expect(before.length).toBeLessThan(60)
    expect(await read()).toEqual(many.flatMap((id) => [`Do ${id}`, `${id} done`]))
  })

  it('keeps no message waiting, and is read to its end after that turn', async () => {
    const chat = await session({ heldCharacters: 60_000 })
    const many = Array.from({ length: 30 }, (_, at) => `U${at}`)
    await writeFile(
      chat.first,
      lines([meta(), ...many.flatMap((id) => turn(id, { answer: `${id} done ${BIG}` }))]),
    )
    await chat.history.refresh()
    chat.endless = 3
    const opened = chat.history.load(CHAT)
    // The message is sent, and what was read so far is there.
    expect(await chat.history.loadForTurn(CHAT)).toBe(true)
    expect(await opened).toBe(true)
    const before = chat.shown()
    expect(before.length).toBeGreaterThan(2)
    expect(before.length).toBeLessThan(60)
    // Its turn runs.
    chat.busy = true
    expect(await chat.history.pollLive()).toEqual([])
    await chat.history.load(CHAT)
    expect(chat.shown()).toEqual(before)
    // And ends.
    chat.busy = false
    await chat.history.pollLive()
    await chat.history.load(CHAT)
    expect(chat.shown()).toEqual(many.flatMap((id) => [`Do ${id}`, `${id} done`]))
    expect(await chat.history.pollLive()).toEqual([CHAT])
    expect(chat.begun).toBe(1)
  })

  it('keeps no message waiting after the Undo of a restore, and has every turn once', async () => {
    const chat = await session({ heldCharacters: 60_000 })
    const many = Array.from({ length: 30 }, (_, at) => `U${at}`)
    await writeFile(
      chat.first,
      lines([meta(), ...many.flatMap((id) => turn(id, { answer: `${id} done ${BIG}` }))]),
    )
    const all = await chat.read()
    await chat.store.indexHistory(CHAT)
    const before = chat.store.lastSeq(CHAT)
    runHere(chat.store, 'Own', 'own words')
    await chat.store.indexHistory(CHAT)
    const undo = chat.store.saveRestoreUndo(CHAT, before, 'commit')
    chat.store.applyRestoreUndo(CHAT, undo)
    // The next message: all of the session is read again, and that would take minutes.
    chat.endless = chat.parts + 3
    await chat.history.loadForTurn(CHAT)
    runHere(chat.store, 'Next', 'next words')
    await chat.history.pollLive()
    await chat.history.load(CHAT)
    expect(chat.shown()).toEqual([...all, 'own words', 'next words'])
  })

  it('is left at once when the app closes, and goes on from there', async () => {
    const chat = await session({ heldCharacters: 60_000 })
    const many = Array.from({ length: 30 }, (_, at) => `U${at}`)
    await writeFile(
      chat.first,
      lines([meta(), ...many.flatMap((id) => turn(id, { answer: `${id} done ${BIG}` }))]),
    )
    const parts = await chat.closed(3)
    expect(parts).toBe(3)
    expect(chat.shown().length).toBeGreaterThan(0)
    expect(await chat.read()).toEqual(many.flatMap((id) => [`Do ${id}`, `${id} done`]))
    expect(chat.begun).toBe(1)
  })

  it('goes on in the same way when all of a chat is read again', async () => {
    const chat = await session({ heldCharacters: 60_000 })
    const many = Array.from({ length: 30 }, (_, at) => `U${at}`)
    const longTurn = (id: string) => turn(id, { answer: `${id} done ${BIG}` })
    await writeFile(chat.first, lines([meta(), ...many.flatMap(longTurn)]))
    const all = await chat.read()
    await chat.elsewhere((db) =>
      db.exec("UPDATE provider_history SET loaded_revision = 'of the older build'"),
    )
    const before = chat.begun
    // Turns start here again and again, each after a part or two.
    let times = 0
    while (await chat.interrupted(12)) times += 1
    expect(times).toBeGreaterThan(1)
    expect(chat.begun).toBe(before + 1)
    expect(chat.shown()).toEqual(all)

    // What the session took back meanwhile is not kept by the parts from before.
    await chat.elsewhere((db) =>
      db.exec("UPDATE provider_history SET loaded_revision = 'of the older build'"),
    )
    expect(await chat.interrupted(12)).toBe(true)
    await appendFile(
      chat.first,
      lines([event({ type: 'thread_rolled_back', num_turns: 29 }), ...turn('V')]),
    )
    expect(await chat.read()).toEqual([...all.slice(0, 2), 'Do V', 'V done'])
  })

  it('goes on from its end when the session grew during the last part', async () => {
    const chat = await session({ heldCharacters: 60_000 })
    const many = Array.from({ length: 12 }, (_, at) => `U${at}`)
    const longTurn = (id: string) => turn(id, { answer: `${id} done ${BIG}` })
    await writeFile(chat.first, lines([meta(), ...many.flatMap(longTurn)]))
    const all = await chat.read()
    // The app ended while the first part of a first import was merged.
    await chat.elsewhere((db) =>
      db.exec('UPDATE provider_history SET loaded_revision = NULL, read_mark = NULL'),
    )
    const before = chat.begun
    const later = ['V0', 'V1', 'V2']
    chat.atEnd = async () => {
      const id = later.shift()
      if (!id) return
      await appendFile(chat.first, lines(longTurn(id)))
      await chat.history.refresh()
    }
    const added = later.flatMap((id) => [`Do ${id}`, `${id} done`])
    expect(await chat.read()).toEqual([...all, ...added])
    expect(chat.begun).toBe(before + 1)
  })

  it('looks once at each turn that ran here, and for that at no other row', async () => {
    const during = countLooks()
    const { first, store, read } = await session()
    const many = Array.from({ length: 200 }, (_, at) => `T${at}`)
    await writeFile(first, lines([meta(), ...many.flatMap((id) => turn(id))]))
    await read()
    runHere(store, 'mine-1', 'One')
    const seen = noLocalHistory()
    const found = async () => {
      const rows = await store.localHistory(CHAT, seen)
      expect(rows).toEqual(await store.localHistory(CHAT))
      return rows.length
    }
    expect((await during(() => store.localHistory(CHAT, seen))).looks).toBeLessThan(10)
    expect((await during(() => store.localHistory(CHAT, seen))).looks).toBe(0)
    expect(await found()).toBe(3)

    const before = store.lastSeq(CHAT)
    runHere(store, 'mine-2', 'Two')
    expect((await during(() => store.localHistory(CHAT, seen))).looks).toBeLessThan(10)
    expect(await found()).toBe(6)
    // What a restore takes out is not remembered, and what its Undo brings back is found.
    const undo = store.saveRestoreUndo(CHAT, before, 'commit')
    expect(await found()).toBe(3)
    store.applyRestoreUndo(CHAT, undo)
    expect(await found()).toBe(6)
  })

  it('goes through the rows it has once, in however many parts it is read again', async () => {
    const during = countLooks()
    const chat = await session({ heldCharacters: 2_000 })
    const many = Array.from({ length: 200 }, (_, at) => `T${at}`)
    await writeFile(chat.first, lines([meta(), ...many.flatMap((id) => turn(id))]))
    const all = await chat.read()
    await chat.elsewhere((db) => {
      db.exec("UPDATE provider_history SET loaded_revision = 'older', read_mark = NULL")
    })
    const before = chat.parts
    const { looks, rows } = await during(() => chat.read())
    const stored = chat.store.history(CHAT).length
    expect(chat.parts - before).toBeGreaterThan(20)
    expect(looks).toBeLessThan(2 * stored)
    expect(rows).toBeLessThan(6 * stored)
    expect(chat.shown()).toEqual(all)
  })

  it('has every turn of its read-only copy before that one goes', async () => {
    const { first, store, read, restart, shown } = await session({ heldCharacters: 1e9 })
    const many = Array.from({ length: 10 }, (_, at) => `T${at}`)
    await writeFile(
      first,
      lines([meta(), ...many.flatMap((id) => turn(id, { answer: `${id} done ${BIG}` }))]),
    )
    const all = await read()
    expect(all).toHaveLength(20)
    store.addThread({ id: 'mine', provider: 'codex', projectPath: PROJECT, title: 'Mine' })
    store.setProviderSessionId('mine', 'long')
    restart({ heldCharacters: 30_000 })
    expect(await read('mine')).toEqual(all)
    expect(store.thread(CHAT)).toBeUndefined()
    expect(shown('mine')).toEqual(all)
  })

  it('shows again what an older build hid in between', async () => {
    const chat = await session()
    await writeFile(chat.first, lines([meta(), ...turn('A1')]))
    await writeFile(chat.second, lines([meta(), ...turn('B1')]))
    const all = await chat.read()
    // It reads the newest file only, notes its own revision and knows no mark.
    await chat.elsewhere((db) => {
      db.exec(`UPDATE provider_history_events SET active = 0 WHERE event_seq IN
        (SELECT seq FROM events WHERE payload LIKE '%import:A1%')`)
      db.exec("UPDATE provider_history SET loaded_revision = 'of the older build'")
    })
    expect(await chat.read()).toEqual(all)
    await appendFile(chat.second, lines(turn('B2')))
    expect(await chat.read()).toEqual([...all, 'Do B2', 'B2 done'])
  })

  it('shows no turn that was taken back, also not the newest one it had', async () => {
    const { first, read } = await session()
    await writeFile(first, lines([meta(), ...turn('T1'), ...turn('T2')]))
    await read()
    await appendFile(
      first,
      lines([event({ type: 'thread_rolled_back', num_turns: 1 }), ...turn('T3')]),
    )
    expect(await read()).toEqual(['Do T1', 'T1 done', 'Do T3', 'T3 done'])
    await appendFile(first, lines(turn('T4')))
    expect(await read()).toEqual(['Do T1', 'T1 done', 'Do T3', 'T3 done', 'Do T4', 'T4 done'])
  })

  it.each([
    ['grew since', true],
    ['stayed as it was', false],
  ])(
    'is whole again when it was removed and its session, which %s, taken in anew',
    async (_, grew) => {
      const { first, store, read, restart, adopt, cutShort } = await session()
      await writeFile(first, lines([meta(), ...turn('T1'), ...turn('T2')]))
      const before = await read()
      store.deleteThread(CHAT)
      restart()
      await read()
      adopt()
      // The app ends before the first read is done.
      await cutShort(0)
      if (grew) await appendFile(first, lines(turn('T3')))
      expect(await read()).toEqual([...before, ...(grew ? ['Do T3', 'T3 done'] : [])])
    },
  )

  it('shows once a prompt whose turn got its name later', async () => {
    const { first, read } = await session()
    // An old Codex named no turns, and its last prompt got no answer.
    await writeFile(
      first,
      lines([
        meta(),
        event({ type: 'user_message', message: 'First' }),
        said('Answer'),
        event({ type: 'user_message', message: 'Second' }),
      ]),
    )
    expect(await read()).toEqual(['First', 'Answer', 'Second'])
    await appendFile(first, lines(turn('new', { prompt: 'Third' })))
    const all = ['First', 'Answer', 'Second', 'Third', 'new done']
    expect(await read()).toEqual(all)
    await appendFile(first, lines(turn('newer')))
    expect(await read()).toEqual([...all, 'Do newer', 'newer done'])
  })

  it('shows how a command ended that outlived its turn', async () => {
    const { first, store, read } = await session()
    const call = [
      record('response_item', {
        type: 'function_call',
        call_id: 'bg',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'pnpm test' }),
      }),
      record('response_item', { type: 'function_call_output', call_id: 'bg', output: 'running' }),
    ]
    await writeFile(first, lines([meta(), ...turn('T1', { ends: false }), ...call, end('T1')]))
    await appendFile(first, lines(turn('T2')))
    expect(await read()).toEqual(['Do T1', 'T1 done', 'running', 'Do T2', 'T2 done'])
    const done = event({
      type: 'item_completed',
      turn_id: 'T1',
      item: {
        type: 'CommandExecution',
        id: 'bg',
        command: ['pnpm', 'test'],
        aggregated_output: 'final output',
        exit_code: 1,
        status: 'failed',
      },
    })
    await appendFile(first, lines([done, ...turn('T3')]))
    const all = ['Do T1', 'T1 done', 'final output', 'Do T2', 'T2 done', 'Do T3', 'T3 done']
    expect(await read()).toEqual(all)
    const command = store
      .history(CHAT)
      .flatMap(({ event }) =>
        event.type === 'item.completed' && event.item.type === 'command' ? [event.item] : [],
      )
    expect(command).toMatchObject([{ status: 'failed', exitCode: 1, turnId: 'import:T1' }])
  })
})

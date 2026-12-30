import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCodexHistorySource, type CodexHistoryOptions } from '@harness/adapter-codex'
import type { DomainEvent } from '@harness/contracts'
import { ProviderHistory } from './provider-history.js'
import { orderProviderHistory } from './provider-history-order.js'
import { Store } from './store.js'

const CHAT = 'external:codex:old'
const PROJECT = path.resolve('/project')
const cleanUps: Array<() => unknown> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanUp of cleanUps.splice(0).toReversed()) await cleanUp()
})

let clock = Date.parse('2026-12-01T10:00:00.000Z')
const record = (type: string, payload: unknown) => {
  clock += 1000
  return { timestamp: new Date(clock).toISOString(), type, payload }
}
const event = (payload: unknown) => record('event_msg', payload)
const turn = (id: string, more = '') => [
  event({ type: 'task_started', turn_id: id }),
  event({ type: 'user_message', message: `Do ${id}` }),
  event({ type: 'agent_message', message: `${id} done${more}` }),
  event({ type: 'task_complete', turn_id: id }),
]
const lines = (records: unknown[]) => records.map((one) => `${JSON.stringify(one)}\n`).join('')

/** A saved session nobody wrote to for weeks. */
async function session(options: Omit<CodexHistoryOptions, 'codexHome'> = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'packed-history-'))
  cleanUps.push(() => rm(home, { recursive: true, force: true }))
  const folder = path.join(home, 'sessions', '2026', '12', '01')
  await mkdir(folder, { recursive: true })
  const store = new Store(path.join(home, 'chats.db'))
  cleanUps.push(() => store.close())
  store.addProject(PROJECT)
  const file = path.join(folder, 'rollout-2026-12-01T10-00-00-old.jsonl')
  let reads = 0
  const start = () => {
    const source = createCodexHistorySource({ codexHome: home, ...options })
    const readOn = source.readOn!.bind(source)
    source.readOn = (session, asked) => {
      reads += 1
      return readOn(session, asked)
    }
    const history = new ProviderHistory(store, [{ provider: 'codex', history: source }], {
      isBusy: () => false,
      changed: () => undefined,
      log: () => undefined,
    })
    cleanUps.push(() => history.close())
    return history
  }
  let history = start()
  let plain = ''
  /** The time of a file has more digits than can be given to another one here. */
  let written = Date.parse('2026-12-01T12:00:00.000Z')
  const save = async (added: string) => {
    plain += added
    await writeFile(file, plain)
    await utimes(file, new Date(), new Date((written += 60_000)))
  }
  const shown = () =>
    orderProviderHistory(store.history(CHAT)).flatMap(({ event }) =>
      event.type === 'item.completed' ? [(event.item.text ?? '').replace(/ x+$/, '')] : [],
    )
  return {
    file,
    store,
    shown,
    write: (records: unknown[]) =>
      save(lines([record('session_meta', { id: 'old', cwd: PROJECT }), ...records])),
    append: (records: unknown[]) => save(lines(records)),
    restart: () => void (history = start()),
    /** How often the session was read since the last time this was asked. */
    reads: () => {
      const count = reads
      reads = 0
      return count
    },
    async read() {
      await history.refresh()
      await history.load(CHAT)
      return shown()
    },
    /** As Codex does; `frames` that hold a part each are another way to write the same. */
    async pack(frames = 1) {
      const length = Math.ceil(plain.length / frames)
      const parts = Array.from({ length: frames }, (_, at) =>
        zstdCompressSync(plain.slice(at * length, (at + 1) * length)),
      )
      await writeFile(`${file}.zst`, Buffer.concat(parts))
      await utimes(`${file}.zst`, new Date(), new Date(written))
      await rm(file)
    },
    async unpack() {
      await writeFile(file, plain)
      await rm(`${file}.zst`)
    },
  }
}

/** A turn the app ran itself in the chat, which its session holds too. */
function runHere(store: Store, id: string) {
  const createdAt = clock + 1000
  const message = (role: 'user' | 'assistant', text: string): DomainEvent => ({
    type: 'item.completed',
    item: {
      id: `${id}-${role}`,
      turnId: id,
      type: 'message',
      role,
      status: 'completed',
      text,
      createdAt,
    },
  })
  const events: DomainEvent[] = [
    { type: 'turn.started', turn: { id, threadId: CHAT, status: 'running', createdAt } },
    message('user', `Do ${id}`),
    message('assistant', `${id} done`),
    { type: 'turn.completed', turnId: id, status: 'completed', completedAt: createdAt + 3000 },
  ]
  for (const one of events) store.append(CHAT, one)
  return turn(id)
}

const shownOf = (...ids: string[]) => ids.flatMap((id) => [`Do ${id}`, `${id} done`])

describe('a chat whose saved session Codex packed', () => {
  it('has every turn once before and after, and goes on where Codex does', async () => {
    const chat = await session()
    await chat.write([...turn('A'), ...turn('B')])
    await chat.read()
    await chat.append(runHere(chat.store, 'mine'))
    const all = shownOf('A', 'B', 'mine')
    expect(await chat.read()).toEqual(all)
    chat.reads()

    await chat.pack()
    expect(await chat.read()).toEqual(all)
    chat.restart()
    expect(await chat.read()).toEqual(all)
    // Packing changed nothing in it.
    expect(chat.reads()).toBe(0)

    await chat.unpack()
    await chat.append(turn('C'))
    expect(await chat.read()).toEqual([...all, ...shownOf('C')])
  })

  it.each([
    ['short', {}],
    ['long', { longSessionBytes: 0, heldCharacters: 30_000 }],
  ])('loses and doubles nothing when a %s one is read again', async (_, options) => {
    const chat = await session(options)
    const many = Array.from({ length: 12 }, (_, at) => `T${at}`)
    await chat.write(many.flatMap((id) => turn(id, ` ${'x'.repeat(5_000)}`)))
    await chat.read()
    await chat.append(runHere(chat.store, 'mine'))
    const all = shownOf(...many, 'mine')
    expect(await chat.read()).toEqual(all)
    chat.reads()
    // In several frames it does not say how long it is, so it counts as changed.
    await chat.pack(4)
    expect(await chat.read()).toEqual(all)
    expect(chat.reads()).toBeGreaterThan(0)
    await chat.unpack()
    await chat.append(turn('later'))
    expect(await chat.read()).toEqual([...all, ...shownOf('later')])
  })

  it('is taken in for the first time, part by part', async () => {
    const chat = await session({ longSessionBytes: 0, heldCharacters: 30_000 })
    const many = Array.from({ length: 12 }, (_, at) => `T${at}`)
    await chat.write(many.flatMap((id) => turn(id, ` ${'x'.repeat(5_000)}`)))
    await chat.pack(3)
    expect(await chat.read()).toEqual(shownOf(...many))
    expect(chat.reads()).toBeGreaterThan(1)
  })

  it('says that its file is damaged, and keeps what it has', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const chat = await session()
    // Long enough that its beginning can still be read.
    const noise = randomBytes(200_000).toString('hex')
    await chat.write([...turn('A'), ...turn('B'), event({ type: 'token_count', noise })])
    await chat.pack()
    const damage = async () => {
      const whole = await readFile(`${chat.file}.zst`)
      await writeFile(`${chat.file}.zst`, whole.subarray(0, whole.length - 8))
      return () => writeFile(`${chat.file}.zst`, whole)
    }
    const repair = await damage()
    await expect(chat.read()).rejects.toThrow(/saved file of this chat is damaged/)
    await repair()
    expect(await chat.read()).toEqual(shownOf('A', 'B'))
    await damage()
    chat.restart()
    expect(await chat.read()).toEqual(shownOf('A', 'B'))
  })
})

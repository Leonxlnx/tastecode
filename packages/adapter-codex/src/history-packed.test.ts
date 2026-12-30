import { appendFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DomainEvent } from '@harness/contracts'
import { createCodexHistorySource, type CodexHistoryOptions } from './history.js'
import { liveCodexSessions } from './live-sessions.js'
import { pack } from './packed-rollout.test-support.js'
import { readCodexSubagentTranscript } from './subagent-transcript.js'

const { opened } = vi.hoisted(() => ({ opened: [] as string[] }))
/** Runs once, right before the first look at a listed file. */
const beforeStat = vi.hoisted(() => ({ run: undefined as ((file: string) => unknown) | undefined }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    stat: (async (file: string) => {
      const run = file.includes('rollout-') ? beforeStat.run : undefined
      if (run) beforeStat.run = undefined
      await run?.(file)
      return fs.stat(file)
    }) as typeof fs.stat,
  }
})
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    createReadStream: ((file, options) => {
      opened.push(String(file))
      return fs.createReadStream(file, options)
    }) as typeof fs.createReadStream,
  }
})

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const THREAD = '019c0000-0000-7000-8000-000000000001'
const LAST_WEEK = new Date('2026-12-01T12:00:00.123Z')
let clock = Date.parse('2026-12-01T10:00:00.000Z')
const record = (type: string, payload: unknown) => {
  clock += 1000
  return { timestamp: new Date(clock).toISOString(), type, payload }
}
const event = (payload: unknown) => record('event_msg', payload)
const lines = (records: unknown[]) => records.map((one) => `${JSON.stringify(one)}\n`).join('')
const run = (turn_id: string, id: string, output: string) => [
  record('response_item', {
    type: 'function_call',
    call_id: id,
    name: 'exec_command',
    arguments: JSON.stringify({ cmd: `run ${id}` }),
  }),
  record('response_item', { type: 'function_call_output', call_id: id, output }),
  event({
    type: 'item_completed',
    turn_id,
    item: { type: 'CommandExecution', id, command: ['run', id], aggregated_output: output },
  }),
]
const turn = (id: string, steps = 2, output = 'done') => [
  event({ type: 'task_started', turn_id: id }),
  event({ type: 'user_message', message: `Do ${id} – ü` }),
  ...Array.from({ length: steps }, (_, at) => run(id, `${id}-${at}`, output)).flat(),
  event({ type: 'agent_message', message: `${id} is done` }),
  event({ type: 'task_complete', turn_id: id }),
]
const meta = (id: string, more: object = {}) =>
  record('session_meta', { id, cwd: '/project', timestamp: new Date(clock).toISOString(), ...more })

async function home() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codex-packed-'))
  roots.push(root)
  const save = async (
    records: unknown[],
    { id = THREAD, folder = 'sessions/2026/12/01', stamp = '10-00-00', more = {} } = {},
  ) => {
    await mkdir(path.join(root, folder), { recursive: true })
    const file = path.join(root, folder, `rollout-2026-12-01T${stamp}-${id}.jsonl`)
    await writeFile(file, lines([meta(id.split('_')[0]!, more), ...records]))
    await utimes(file, LAST_WEEK, LAST_WEEK)
    return file
  }
  const start = (options: CodexHistoryOptions = {}) =>
    createCodexHistorySource({ codexHome: root, ...options })
  /** What Codex does before it goes on in a packed thread. */
  const unpack = async (packed: string) => {
    const file = packed.slice(0, -4)
    await writeFile(file, zstdDecompressSync(await readFile(packed)))
    await rm(packed)
    return file
  }
  return { root, save, start, unpack }
}

/** Every part of a session as the server asks for them, and what each began after. */
async function inParts(source: ReturnType<typeof createCodexHistorySource>) {
  const [session] = await source.list()
  const reads = []
  let since: string | undefined
  do {
    const read = await source.readOn!(session!, since ? { since } : {})
    reads.push(read)
    since = read.mark
  } while (reads.at(-1)!.until !== undefined)
  return reads
}
const eventsOf = (reads: Array<{ events: DomainEvent[] }>) => reads.flatMap(({ events }) => events)

describe('a session Codex packed', () => {
  it('is listed and read like the plain one', async () => {
    const { save, start } = await home()
    const file = await save([...turn('one'), ...turn('two')])
    const [plain] = await start().list()
    const events = await start().read(plain!)
    expect(events.length).toBeGreaterThan(10)

    const packed = await pack(file)
    const source = start()
    const [session] = await source.list()
    // The same revision: a chat that was read from the plain file is not read again.
    expect(session).toEqual({ ...plain, locator: packed })
    expect(await source.read(session!)).toEqual(events)
  })

  it.each([
    ['of several frames', { frames: 7 }],
    ['with checksums', { frames: 3, checksum: true }],
    ['that does not say how long it is', { sized: false }],
  ])('is read whole from a file %s', async (_, options) => {
    const { save, start } = await home()
    const file = await save([...turn('one'), ...turn('two')])
    const events = await start().read((await start().list())[0]!)
    await pack(file, options)
    const source = start()
    const [session] = await source.list()
    expect(session).toMatchObject({ id: THREAD, workspacePath: '/project' })
    expect(await source.read(session!)).toEqual(events)
  })

  it('has the title, folder and dates its state index gives the plain file', async () => {
    const { root, save, start } = await home()
    const file = await save(turn('one'))
    await writeFile(
      path.join(root, 'session_index.jsonl'),
      lines([{ id: THREAD, thread_name: 'Its name', updated_at: '2026-12-01T11:00:00Z' }]),
    )
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    db.exec(
      'CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, preview TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER, source TEXT, archived INTEGER)',
    )
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, 1, 2, ?, ?, ?, 0)').run(
      THREAD,
      file,
      '/from the index',
      'First words',
      'First words',
      1_000,
      2_000,
      'cli',
    )
    db.close()
    const [plain] = await start().list()
    expect(plain).toMatchObject({ title: 'Its name', workspacePath: '/from the index' })
    const packed = await pack(file)
    const [session] = await start().list()
    expect(session).toEqual({ ...plain, locator: packed })
  })

  it('is one chat while both files are there, read from the plain one', async () => {
    const { save, start } = await home()
    const file = await save(turn('one'))
    await pack(file, { beside: true })
    await appendFile(file, lines(turn('two')))
    const sessions = await start().list()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({ locator: file })
    expect(JSON.stringify(await start().read(sessions[0]!))).toContain('two is done')
  })

  it('is found when Codex packs or unpacks it after the listing', async () => {
    const { save, start, unpack } = await home()
    const file = await save(turn('one'))
    const source = start()
    const [session] = await source.list()
    const events = await source.read(session!)
    const packed = await pack(file)
    expect(await source.read(session!)).toEqual(events)
    const later = start()
    const [listed] = await later.list()
    await unpack(packed)
    expect(await later.read(listed!)).toEqual(events)
  })

  it('is listed when Codex packs or unpacks it in the middle of the listing', async () => {
    const { root, save } = await home()
    const file = await save(turn('a'))
    const source = createCodexHistorySource({ codexHome: root })
    beforeStat.run = () => pack(file)
    await expect(source.list()).resolves.toMatchObject([{ id: THREAD }])
    expect(beforeStat.run).toBeUndefined()

    const plain = zstdDecompressSync(await readFile(`${file}.zst`))
    beforeStat.run = async () => {
      await writeFile(file, plain)
      await rm(`${file}.zst`)
    }
    const again = createCodexHistorySource({ codexHome: root })
    await expect(again.list()).resolves.toMatchObject([{ id: THREAD }])
    expect(beforeStat.run).toBeUndefined()
  })

  it('names turns without an id alike in both forms', async () => {
    const { save, start } = await home()
    const old = (words: string) => [
      event({ type: 'user_message', message: words }),
      event({ type: 'agent_message', message: `${words}!` }),
    ]
    const first = await save([...old('a'), ...old('b')])
    const second = await save(old('c'), { stamp: '11-00-00' })
    const events = await start().read((await start().list())[0]!)
    expect(events.filter(({ type }) => type === 'turn.started')).toHaveLength(3)
    await pack(first)
    expect(await start().read((await start().list())[0]!)).toEqual(events)
    await pack(second)
    expect(await start().read((await start().list())[0]!)).toEqual(events)
  })

  it('brings the turns of a packed thread it was forked from, as far as they count', async () => {
    const { save, start } = await home()
    const parent = await save([...turn('one'), ...turn('two')])
    const bytes = Buffer.byteLength(
      (await readFile(parent, 'utf8')).split('\n').slice(0, 11).join('\n') + '\n',
    )
    const fork = '019c0000-0000-7000-8000-000000000002'
    const base = { thread_id: THREAD, end_byte_offset: bytes }
    const child = await save(turn('three'), {
      id: fork,
      stamp: '11-00-00',
      more: { forked_from_id: THREAD, history_base: base },
    })
    const find = async () => (await start().list()).find(({ id }) => id === fork)!
    const events = await start().read(await find())
    const started = events.flatMap((one) => (one.type === 'turn.started' ? [one.turn.id] : []))
    expect(started).toEqual(['one', 'three'])
    await pack(parent, { frames: 2 })
    expect(await start().read(await find())).toEqual(events)
    await pack(child)
    expect(await start().read(await find())).toEqual(events)
  })

  it('does not count as running', async () => {
    const { root, save, start } = await home()
    const file = await save([event({ type: 'task_started', turn_id: 'one' })])
    const packed = await pack(file)
    const [session] = await start().list()
    const now = (await stat(packed)).mtimeMs + 1_000
    expect(await liveCodexSessions(root, [session!], new Map(), now)).toEqual([])
  })

  it("shows a sub-agent's work from its packed file", async () => {
    const { root, save } = await home()
    const file = await save([...turn('one'), ...turn('two')])
    const { items } = await readCodexSubagentTranscript(root, THREAD)
    expect(items.length).toBeGreaterThan(4)
    await pack(file, { frames: 3 })
    expect((await readCodexSubagentTranscript(root, THREAD)).items).toEqual(items)
  })
})

describe('a very long session Codex packed', () => {
  const LONG = { longSessionBytes: 0, heldCharacters: 40_000 }
  const twelve = () =>
    Array.from({ length: 12 }, (_, at) => turn(`turn-${at}`, 1 + (at % 3), 'x'.repeat(5_000)))

  it('is read in the same parts, and unpacked once for all of them', async () => {
    const { save, start } = await home()
    const file = await save(twelve().flat())
    const plain = await inParts(start(LONG))
    expect(plain.length).toBeGreaterThan(3)
    await pack(file, { frames: 5 })
    const source = start(LONG)
    await source.list()
    opened.length = 0
    expect(await inParts(source)).toEqual(plain)
    // Each part looks at the first record; the rest goes on where the last part ended.
    expect(opened.filter((name) => name.endsWith('.zst')).length).toBe(plain.length + 1)
    source.dispose?.()
  })

  it('goes on from a mark after a restart and when a part is asked for twice', async () => {
    const { save, start } = await home()
    const file = await save(twelve().flat())
    const plain = await inParts(start(LONG))
    await pack(file)
    for (const [at, { mark }] of plain.slice(0, -1).entries()) {
      const source = start(LONG)
      const [session] = await source.list()
      expect(await source.readOn!(session!, { since: mark! })).toEqual(plain[at + 1])
      // What it stands at now is behind that mark.
      expect(await source.readOn!(session!, { since: mark! })).toEqual(plain[at + 1])
      source.dispose?.()
    }
  })

  it('goes on from the mark in what Codex unpacked and wrote on to', async () => {
    const { save, start, unpack } = await home()
    const packed = await pack(await save(twelve().flat()))
    const { mark } = (await inParts(start(LONG))).at(-1)!
    await appendFile(await unpack(packed), lines(turn('later')))
    const source = start(LONG)
    const read = await source.readOn!((await source.list())[0]!, { since: mark! })
    expect(read.later).toBe(true)
    const started = read.events.flatMap((one) => (one.type === 'turn.started' ? [one.turn.id] : []))
    expect(started).toEqual(['turn-11', 'later'])
  })

  it('does not go on in a file that was packed anew', async () => {
    const { save, start, unpack } = await home()
    const packed = await pack(await save(twelve().flat()))
    const source = start(LONG)
    const [session] = await source.list()
    const first = await source.readOn!(session!)
    const file = await unpack(packed)
    await appendFile(file, lines(turn('later')))
    await pack(file)
    const reads = [first]
    while (reads.at(-1)!.until !== undefined)
      reads.push(await source.readOn!(session!, { since: reads.at(-1)!.mark! }))
    expect(JSON.stringify(eventsOf(reads))).toContain('later is done')
    source.dispose?.()
  })

  it('stops being read when that is called off', async () => {
    const { save, start } = await home()
    await pack(await save(twelve().flat()))
    const source = start(LONG)
    const [session] = await source.list()
    const { mark } = await source.readOn!(session!)
    const callOff = new AbortController()
    const reading = source.readOn!(session!, { since: mark!, signal: callOff.signal })
    callOff.abort()
    await expect(reading).rejects.toThrow(/abort/i)
    // The rest is there for the next one.
    expect((await source.readOn!(session!, { since: mark! })).events.length).toBeGreaterThan(0)
    source.dispose?.()
  })
})

describe('a packed session that is damaged', () => {
  const cut = async (file: string, bytes: number) => {
    const whole = await readFile(file)
    await writeFile(file, whole.subarray(0, bytes < 0 ? whole.length + bytes : bytes))
  }

  it.each([
    ['cut off', '01-00-00', (file: string) => cut(file, -5)],
    ['not packed', '02-00-00', (file: string) => writeFile(file, 'something else, long enough')],
    ['empty', '03-00-00', (file: string) => cut(file, 0)],
  ])('is one line when it is %s, and leaves the others alone', async (_, stamp, damage) => {
    const { save, start } = await home()
    const file = await save([...turn('one'), ...turn('two')], { stamp })
    const [plain] = await start().list()
    await save(turn('other'), { id: '019c0000-0000-7000-8000-000000000009' })
    const packed = await pack(file)
    const source = start()
    await source.list()
    await damage(packed)
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    for (const read of [source.read, source.readOn!, source.read])
      await expect(read(plain!)).rejects.toMatchObject({
        code: 'UNREADABLE_PROVIDER_HISTORY',
        message: expect.stringMatching(/damaged and cannot be read: rollout-.*\.zst$/),
      })
    expect(said.mock.calls.flat().filter((line) => String(line).includes(stamp))).toHaveLength(1)
    const others = await start().list()
    expect(others.map(({ id }) => id)).toContain('019c0000-0000-7000-8000-000000000009')
  })

  it('is read again once it is whole', async () => {
    const { save, start } = await home()
    const packed = await pack(await save(turn('one')))
    const whole = await readFile(packed)
    const source = start()
    const [session] = await source.list()
    await cut(packed, 60)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(source.read(session!)).rejects.toThrow(/damaged/)
    await writeFile(packed, whole)
    expect((await source.read(session!)).length).toBeGreaterThan(3)
  })
})

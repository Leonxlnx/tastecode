import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCodexHistorySource } from '@harness/adapter-codex'
import { ProviderHistory } from './provider-history.js'
import { orderProviderHistory } from './provider-history-order.js'
import { Store } from './store.js'

/** A chat goes back while its saved session, which also runs elsewhere, is read in parts. */

const CHAT = 'external:codex:long'
const PROJECT = path.resolve('/project')
const done: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const end of done.splice(0)) await end()
  vi.useRealTimers()
})

/** Numbers that are the same in every run. */
function random(seed: number) {
  let state = seed
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) % below
  }
}

/** `parts`: read as a long session is, on from the last read and a few turns at a time. */
async function setup(parts: boolean) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'harness-history-restore-'))
  const folder = path.join(home, 'sessions', '2026', '12', '01')
  await mkdir(folder, { recursive: true })
  const file = path.join(folder, 'rollout-2026-12-01T10-00-00-long.jsonl')
  const store = new Store(path.join(home, 'chats.db'))
  store.addProject(PROJECT)
  let clock = Date.now() - 3_600_000
  const line = (type: string, payload: unknown) =>
    `${JSON.stringify({ timestamp: new Date((clock += 1000)).toISOString(), type, payload })}\n`
  await writeFile(file, line('session_meta', { id: 'long', cwd: PROJECT, timestamp: clock }))
  /** How often a read may look whether the chat is busy before it is. */
  let looks = Infinity
  const history = new ProviderHistory(
    store,
    [
      {
        provider: 'codex',
        history: createCodexHistorySource({
          codexHome: home,
          ...(parts ? { longSessionBytes: 0, heldCharacters: 300 } : {}),
        }),
      },
    ],
    { isBusy: () => (looks -= 1) < 0, changed: () => {}, log: () => {} },
  )
  done.push(async () => {
    await history.close()
    store.close()
    await rm(home, { recursive: true, force: true })
  })
  return {
    store,
    /** Turns taken elsewhere. */
    async outside(...names: string[]) {
      for (const name of names) {
        const event = (payload: unknown) => line('event_msg', payload)
        await appendFile(
          file,
          event({ type: 'task_started', turn_id: name }) +
            event({ type: 'user_message', message: `Do ${name}` }) +
            event({ type: 'agent_message', message: `${name} ${'x'.repeat(200)}` }) +
            event({ type: 'task_complete', turn_id: name }),
        )
      }
    },
    /** A turn taken here. Returns the row before it, as its checkpoint has it. */
    own(name: string): number {
      const before = store.lastSeq(CHAT)
      const createdAt = (clock += 1000)
      const turn = { id: name, threadId: CHAT, status: 'running' as const, createdAt }
      store.append(CHAT, { type: 'turn.started', turn })
      store.append(CHAT, {
        type: 'item.completed',
        item: {
          id: `${name}-asked`,
          turnId: name,
          type: 'message',
          role: 'user',
          status: 'completed',
          text: `Do ${name}`,
          createdAt,
        },
      })
      store.append(CHAT, { type: 'turn.completed', turnId: name, status: 'completed' })
      return before
    },
    /** Later than everything so far, also than a restore a moment ago. */
    now: () => (clock = Math.max(clock, Date.now()) + 1000),
    async read(most = Infinity) {
      looks = Infinity
      await history.refresh()
      looks = most
      await history.load(CHAT)
      looks = Infinity
    },
    async restore(seq: number) {
      await store.indexHistory(CHAT)
      return store.saveRestoreUndo(CHAT, seq, 'commit')
    },
    undo: (token: string) => store.applyRestoreUndo(CHAT, token),
    time: () => clock,
    /** The same by the chat's index, which its pages are read by. */
    async paged() {
      await store.indexHistory(CHAT)
      const rows = await store.historyInSlices(CHAT, store.historyRanges(CHAT)!.ranges)
      return rows.flatMap(({ event }) =>
        event.type === 'item.completed' && event.item.role === 'user'
          ? [event.item.text!.slice(3)]
          : [],
      )
    },
    /** What was asked in the chat, in the order it is shown. */
    asked: () =>
      orderProviderHistory(store.history(CHAT)).flatMap(({ event }) =>
        event.type === 'item.completed' && event.item.role === 'user'
          ? [event.item.text!.slice(3)]
          : [],
      ),
  }
}

describe.each([
  ['in one go', false],
  ['in parts', true],
])('a chat whose session is read %s', (_how, parts) => {
  it('has the turns read while it was restored, once that is undone', async () => {
    const chat = await setup(parts)
    await chat.outside('A')
    await chat.read()
    const undo = await chat.restore(chat.own('Own'))
    await chat.outside('B', 'C')
    await chat.read()
    chat.undo(undo)
    await chat.read()
    expect(chat.asked()).toEqual(['A', 'Own', 'B', 'C'])
    chat.now()
    await chat.outside('D')
    await chat.read()
    expect(chat.asked()).toEqual(['A', 'Own', 'B', 'C', 'D'])
  })

  it.each([
    ['before', false],
    ['after', true],
  ])('has every turn when it is undone %s the rest is read', async (_when, first) => {
    const chat = await setup(parts)
    await chat.outside('A')
    await chat.read()
    const before = chat.own('Own')
    await chat.outside('B', 'C', 'D', 'E', 'F', 'G')
    await chat.read(12)
    if (parts) expect(chat.asked()).not.toContain('G')
    const undo = await chat.restore(before)
    await chat.read(first ? Infinity : 8)
    chat.undo(undo)
    await chat.read()
    await chat.outside('H')
    await chat.read()
    expect(chat.asked()).toEqual(['A', 'Own', 'B', 'C', 'D', 'E', 'F', 'G', 'H'])
  })

  it('goes back to a message, not to what was read before it', async () => {
    const chat = await setup(parts)
    await chat.outside('A')
    await chat.read()
    await chat.outside('B', 'C')
    chat.own('One')
    await chat.outside('D', 'E')
    const before = chat.own('Two')
    await chat.outside('F', 'G')
    await chat.read(12)
    const seen = chat.store.lastSeq(CHAT)

    const undo = await chat.restore(before)
    // The rest is read, and nothing of it is about the restore.
    await chat.read()
    expect(chat.asked()).toEqual(['A', 'B', 'C', 'One', 'D', 'E'])
    expect(await chat.paged()).toEqual(chat.asked())
    // A client that has the withdrawn turns reads the chat again, and only once.
    expect(chat.store.historyRewrittenAfter(CHAT, seen)).toBe(true)
    expect(chat.store.historyRewrittenAfter(CHAT, chat.store.lastSeq(CHAT))).toBe(false)

    const restored = chat.store.lastSeq(CHAT)
    chat.undo(undo)
    expect(chat.store.historyRewrittenAfter(CHAT, restored)).toBe(true)
    await chat.read()
    expect(chat.asked()).toEqual(['A', 'B', 'C', 'One', 'D', 'E', 'Two', 'F', 'G'])
    expect(await chat.paged()).toEqual(chat.asked())
  })

  it('has what the person sees above the message, whatever came first', async () => {
    const met = { restores: 0, undos: 0, cut: 0, stacked: 0 }
    for (let seed = 1; seed <= 24; seed += 1) {
      const next = random(seed)
      const chat = await setup(parts)
      vi.useFakeTimers({ toFake: ['Date'], now: chat.time() })
      const turns: Array<{ name: string; at: number; gone?: number | undefined }> = []
      /** The chat's own turns, with the row a restore to them goes back to. */
      let points: Array<{ name: string; row: number }> = []
      let undos: string[] = []
      let count = 0
      const outside = async () => {
        const name = `${(count += 1)}`
        turns.push({ name, at: chat.time() })
        await chat.outside(name)
        // Read, it ends the Undo.
        undos = []
      }
      await outside()
      await chat.read()
      for (let step = 0; step < 18; step += 1) {
        vi.setSystemTime(chat.now())
        const what = next(8)
        if (what === 0) for (let more = 1 + next(3); more > 0; more -= 1) await outside()
        else if (what < 3) {
          const name = `own${(count += 1)}`
          turns.push({ name, at: chat.time() })
          points.push({ name, row: chat.own(name) })
          undos = []
        } else if (what === 3) {
          await chat.read(4 + next(20))
          met.cut += 1
        } else if (what < 6 && points.length > 0) {
          const { name, row } = points[next(points.length)]!
          const { at } = turns.find((turn) => turn.name === name)!
          undos.push(await chat.restore(row))
          met.restores += 1
          if (undos.length > 1) met.stacked += 1
          for (const turn of turns) if (turn.at >= at) turn.gone ??= undos.length
          points = points.filter((point) => point.row < row)
        } else if (what > 5 && undos.length > 0) {
          const depth = undos.length
          chat.undo(undos.pop()!)
          met.undos += 1
          for (const turn of turns) if (turn.gone === depth) turn.gone = undefined
          // Their rows are where they were.
          points = turns.flatMap(({ name, gone }) => {
            const start = chat.store
              .history(CHAT)
              .find(({ event }) => event.type === 'turn.started' && event.turn.id === name)
            return start && gone === undefined ? [{ name, row: start.seq - 1 }] : []
          })
        }
        // What was withdrawn before the chat went on stays so.
        if (undos.length === 0)
          for (const turn of turns) if (turn.gone !== undefined) turn.gone = Infinity
      }
      vi.setSystemTime(chat.now())
      await chat.read()
      const expected = turns.flatMap(({ name, gone }) => (gone === undefined ? [name] : []))
      expect(chat.asked(), `seed ${seed}`).toEqual(expected)
      expect(await chat.paged(), `seed ${seed}`).toEqual(expected)
      vi.useRealTimers()
      await done.pop()!()
    }
    for (const times of Object.values(met)) expect(times).toBeGreaterThan(1)
  }, 60_000)
})

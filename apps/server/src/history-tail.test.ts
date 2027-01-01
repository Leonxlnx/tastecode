import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { decodeHistoryCursor, type HistoryPage } from './history-page.js'
import { compactHistoryReplay } from './history-replay.js'
import {
  HISTORY_PAGE_LIMITS,
  historyHas,
  readHistoryItem,
  readHistoryPage,
  type HistoryPageLimits,
} from './history-tail.js'
import { removeTestFolder } from './git-fixture.test-support.js'
import { projectHistoryItems } from './side-chat.js'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

const THREAD = 'thread'
const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) removeTestFolder(directory)
})

function newStore(location = ':memory:'): Store {
  const store = new Store(location)
  store.addProject('/repo')
  store.addThread({ id: THREAD, projectPath: '/repo', provider: 'codex', title: 'Long' })
  return store
}

/** A store and its own connection, for writes only a test makes. */
function storeWithHandle(location: string) {
  const exec = vi.spyOn(DatabaseSync.prototype, 'exec')
  try {
    const store = newStore(location)
    return { store, db: exec.mock.contexts[0] as DatabaseSync }
  } finally {
    exec.mockRestore()
  }
}

function fileLocation(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-history-tail-'))
  directories.push(directory)
  return path.join(directory, 'history.db')
}

const newestPage = (store: Store, turnLimit: number, limits?: Partial<HistoryPageLimits>) =>
  readHistoryPage(store, THREAD, { turnLimit }, { ...HISTORY_PAGE_LIMITS, ...limits })

/** Every page of the chat, the newest first. */
async function allPages(
  store: Store,
  turnLimit: number,
  limits?: Partial<HistoryPageLimits>,
): Promise<HistoryPage[]> {
  const pages = [await newestPage(store, turnLimit, limits)]
  while (pages.at(-1)!.page.olderCursor !== null) {
    const before = decodeHistoryCursor(THREAD, pages.at(-1)!.page.olderCursor!)
    const page = await readHistoryPage(
      store,
      THREAD,
      { before, turnLimit },
      { ...HISTORY_PAGE_LIMITS, ...limits },
    )
    expect(page.reset).toBeUndefined()
    pages.push(page)
  }
  return pages
}

const itemsOf = (events: ReadonlyArray<{ event: DomainEvent }>): Item[] =>
  projectHistoryItems(events).filter(({ id }) => !id.startsWith('thread-error:'))
const turnsOf = (events: ReadonlyArray<{ event: DomainEvent }>): string[] =>
  events.flatMap(({ event }) => (event.type === 'turn.started' ? [event.turn.id] : []))

/** The pages put together say what the whole log says, each item as it ended. */
async function expectWholeChat(
  store: Store,
  turnLimit: number,
  limits: Partial<HistoryPageLimits>,
  context: string,
  whole = itemsOf(compactHistoryReplay(store.history(THREAD))),
): Promise<number> {
  const pages = await allPages(store, turnLimit, limits)
  const newest = new Map<string, Item>()
  const seen = new Map<string, number>()
  for (const page of pages)
    for (const item of itemsOf(page.events)) {
      if (!newest.has(item.id)) newest.set(item.id, item)
      seen.set(item.id, (seen.get(item.id) ?? 0) + 1)
    }
  for (const item of whole) expect(newest.get(item.id), `${context}: ${item.id}`).toEqual(item)
  expect(newest.size, context).toBe(whole.length)
  // One that goes on over a cut stands at the front of the newer page; the rest keep their order.
  const once = (items: Item[]) => items.map(({ id }) => id).filter((id) => seen.get(id) === 1)
  expect(once(pages.toReversed().flatMap(({ events }) => itemsOf(events))), context).toEqual(
    once(whole),
  )
  const diffs = new Map<string, string>()
  for (const { event } of pages.toReversed().flatMap(({ events }) => events))
    if (event.type === 'diff.updated') diffs.set(event.turnId, event.diff)
  for (const [turnId, diff] of diffs)
    expect(diff, `${context}: change of ${turnId}`).toBe(store.turnDiff(THREAD, turnId))
  return pages.length
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

const started = (id: string, createdAt = 0): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: THREAD, status: 'running', createdAt },
})
const completed = (turnId: string): DomainEvent => ({
  type: 'turn.completed',
  turnId,
  status: 'completed',
})
const usage = (totalTokens: number): DomainEvent => ({
  type: 'usage.updated',
  usage: {
    inputTokens: totalTokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens,
  },
})
const contextReading = (totalTokens: number, contextWindow: number): DomainEvent => ({
  type: 'usage.updated',
  usage: {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens,
    contextWindow,
  },
})
const approval = (id: string): DomainEvent => ({
  type: 'approval.requested',
  request: { id, kind: 'command', command: 'pnpm test', createdAt: 0 },
})
const question = (id: string, turnId: string): DomainEvent => ({
  type: 'user_input.requested',
  request: {
    id,
    turnId,
    questions: [
      {
        id: 'choice',
        header: 'Choice',
        question: 'Which one?',
        allowOther: true,
        secret: false,
        options: null,
      },
    ],
    autoResolutionMs: null,
    createdAt: 0,
  },
})
const reply = (id: string, turnId: string, text = id): DomainEvent => ({
  type: 'item.completed',
  item: { id, turnId, type: 'message', role: 'assistant', status: 'completed', text, createdAt: 0 },
})
const prompt = (id: string, turnId: string): DomainEvent => ({
  type: 'item.completed',
  item: { id, turnId, type: 'message', role: 'user', status: 'completed', text: id, createdAt: 0 },
})

/** One plain local turn, streamed like a provider would. */
function plainTurn(index: number, extra: DomainEvent[] = []): DomainEvent[] {
  const turnId = `turn-${index}`
  const item: Item = {
    id: `reply-${index}`,
    turnId,
    type: 'message',
    role: 'assistant',
    status: 'started',
    createdAt: 0,
  }
  return [
    prompt(`prompt-${index}`, turnId),
    started(turnId),
    { type: 'item.started', item },
    { type: 'item.delta', turnId, itemId: item.id, textDelta: 'Hel' },
    { type: 'item.delta', turnId, itemId: item.id, textDelta: 'lo' },
    { type: 'item.completed', item: { ...item, status: 'completed', text: 'Hello' } },
    ...extra,
    completed(turnId),
  ]
}

/**
 * A long, untidy session: prompts recorded before their turn starts,
 * overlapping turns, delta-first items, items completed turns later, repeated
 * usage, diff and plan reports, approvals and questions left open or asked
 * again, reviews and thread errors. By default, rows go through both write paths;
 * `oneTransaction` writes the whole session as a single batch instead.
 */
function writeSession(store: Store, seed: number, oneTransaction = false): void {
  const next = mulberry32(seed)
  const chance = (probability: number) => next() < probability
  const count = (max: number) => Math.floor(next() * (max + 1))
  let batch: Array<{ threadId: string; event: DomainEvent }> = []
  const flush = () => {
    if (batch.length > 0) store.appendBatchWithSerializedEvents(batch)
    batch = []
  }
  const write = (event: DomainEvent) => {
    // Consume the same random value so batching keeps the generated events identical.
    if (chance(0.5) || oneTransaction) {
      batch.push({ threadId: THREAD, event })
      if (batch.length >= 16 && !oneTransaction) flush()
    } else {
      flush()
      store.append(THREAD, event)
    }
  }

  const openApprovals: string[] = []
  const openQuestions: string[] = []
  const unfinished: Item[] = []
  let pendingCompletion: string | undefined
  let items = 0
  let tokens = 0
  const turns = 25 + count(25)
  for (let index = 0; index < turns; index += 1) {
    const turnId = `turn-${index}`
    if (chance(0.7)) write(prompt(`prompt-${index}`, turnId))
    write(started(turnId))
    // An earlier provider turn that ended after this one started.
    if (pendingCompletion !== undefined) {
      write(completed(pendingCompletion))
      pendingCompletion = undefined
    }
    for (let itemIndex = count(5); itemIndex >= 0; itemIndex -= 1) {
      const id = `item-${(items += 1)}`
      const item: Item = {
        id,
        turnId,
        type: chance(0.5) ? 'message' : 'command',
        ...(chance(0.5) ? { role: 'assistant' as const } : {}),
        status: 'started',
        createdAt: index,
      }
      const kind = next()
      if (kind < 0.45) {
        write({ type: 'item.started', item: chance(0.2) ? { ...item, turnId: '' } : item })
        for (let delta = count(4); delta >= 0; delta -= 1) {
          write({ type: 'item.delta', turnId, itemId: id, textDelta: `${delta}.` })
        }
        const text = chance(0.3) ? '' : `${id} done`
        write({ type: 'item.completed', item: { ...item, status: 'completed', text } })
      } else if (kind < 0.65) {
        write({ type: 'item.completed', item: { ...item, status: 'completed', text: id } })
      } else if (kind < 0.8) {
        // Recovery input: deltas before any item boundary.
        for (let delta = count(3); delta >= 0; delta -= 1) {
          write({ type: 'item.delta', turnId, itemId: id, textDelta: `${delta}~` })
        }
        if (chance(0.7)) {
          write({ type: 'item.completed', item: { ...item, status: 'completed', text: id } })
        }
      } else if (kind < 0.92) {
        write({ type: 'item.started', item })
        if (chance(0.15)) unfinished.push(item)
        else write({ type: 'item.completed', item: { ...item, status: 'completed' } })
      } else {
        // A tool that finishes a few turns after it started; older ones never do.
        const late = unfinished.findIndex((candidate) => candidate.createdAt >= index - 3)
        if (late >= 0) {
          const [item] = unfinished.splice(late, 1)
          write({ type: 'item.completed', item: { ...item!, status: 'completed', text: 'late' } })
        }
      }
      if (chance(0.25)) write({ type: 'diff.updated', turnId, diff: `diff ${id}` })
      if (chance(0.2))
        write({ type: 'plan.updated', turnId, steps: [{ text: id, status: 'done' }] })
      if (chance(0.3)) write(usage((tokens += 1)))
    }
    if (chance(0.2)) {
      const id = `approval-${index}`
      write(approval(id))
      if (chance(0.5)) write({ type: 'approval.resolved', id })
      else openApprovals.push(id)
    }
    if (chance(0.1) && openApprovals.length > 0) write(approval(openApprovals[0]!))
    if (chance(0.15)) {
      const id = `question-${index}`
      write(question(id, turnId))
      openQuestions.push(id)
    }
    if (chance(0.2) && openQuestions.length > 0) {
      write({ type: 'user_input.resolved', id: openQuestions.shift()! })
    }
    if (chance(0.1)) {
      const review = {
        id: `review-${index}`,
        turnId,
        status: 'in_progress' as const,
        description: 'Run the tests',
        startedAt: 0,
      }
      write({ type: 'approval.review.started', review })
      write({ type: 'approval.review.completed', review: { ...review, status: 'approved' } })
    }
    if (chance(0.05)) write({ type: 'thread.error', threadId: THREAD, message: 'failed' })
    if (chance(0.15)) pendingCompletion = turnId
    else if (chance(0.92)) write(completed(turnId))
  }
  flush()
}

describe('a page read from the end of the log', () => {
  it('leaves nothing out and repeats nothing but what goes on, whatever a page may hold', async () => {
    let split = 0
    for (let seed = 1; seed <= 4; seed += 1) {
      const store = newStore()
      writeSession(store, seed, true)
      const whole = itemsOf(compactHistoryReplay(store.history(THREAD)))
      for (const [turnLimit, bytes, rows] of [
        [10, 700, 64],
        [1, 6_000, 1],
        [10, 6_000, 64],
        [1, 1_000_000, 64],
        [10, 1_000_000, 1],
      ] as const) {
        const context = `seed ${seed}, ${turnLimit} turns, ${bytes} bytes, ${rows} rows`
        const pages = await expectWholeChat(store, turnLimit, { bytes, rows }, context, whole)
        if (bytes === 700) split += pages
      }
      store.close()
    }
    expect(split).toBeGreaterThan(100)
  })

  it('reads only the end of a long thread', async () => {
    const store = newStore()
    for (let index = 0; index < 200; index += 1) {
      store.appendBatchWithSerializedEvents(
        plainTurn(index, [usage(index)]).map((event) => ({ threadId: THREAD, event })),
      )
    }
    const history = vi.spyOn(store, 'history')
    const read = vi.spyOn(store, 'historyRowsFrom')
    const page = await newestPage(store, 10)

    expect(turnsOf(page.events)).toEqual(Array.from({ length: 10 }, (_, at) => `turn-${190 + at}`))
    const rows = read.mock.results.reduce(
      (total, result) => total + (result.value as { rows: unknown[] }).rows.length,
      0,
    )
    expect(rows).toBeLessThan(200)
    expect(history).not.toHaveBeenCalled()
    store.close()
  })

  it('splits a turn that is too big for one page', async () => {
    const store = newStore()
    const append = (events: DomainEvent[]) =>
      store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
    const step = (index: number): DomainEvent => ({
      type: 'item.completed',
      item: {
        id: `step-${index}`,
        turnId: 'big',
        type: 'command',
        status: 'completed',
        command: 'pnpm test',
        text: `${index} ${'x'.repeat(50_000)}`,
        createdAt: 0,
      },
    })
    append(plainTurn(0))
    append([prompt('ask', 'big'), started('big')])
    for (let from = 0; from < 1_000; from += 100)
      append(Array.from({ length: 100 }, (_, index) => step(from + index)))
    append([{ type: 'diff.updated', turnId: 'big', diff: 'change' }, completed('big')])

    const pages = await allPages(store, 30)
    expect(pages).toHaveLength(6)
    for (const [index, { events, page }] of pages.entries()) {
      expect(JSON.stringify(events).length).toBeLessThan(820_000)
      if (index === pages.length - 1) {
        expect(turnsOf(events)).toEqual(['turn-0', 'big'])
        expect(page.opening).toBeUndefined()
        continue
      }
      // Each part says which turn it is of, and which prompt it answers.
      expect(events[0]!.event).toMatchObject({ type: 'turn.started', turn: { id: 'big' } })
      expect(page.opening?.map(({ event }) => event)).toEqual([prompt('ask', 'big')])
    }
    // The turn's end and its change are on its newest part only.
    const types = pages.map(({ events }) => events.map(({ event }) => event.type))
    expect(types.map((list) => list.includes('diff.updated'))).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ])
    expect(await readHistoryItem(store, THREAD, 'step-500')).toMatchObject({
      text: `500 ${'x'.repeat(50_000)}`,
    })

    // Looking for something in the chat begins at its end and stops where it is.
    const reads = vi.spyOn(store, 'historyRowsFrom')
    const named = (id: string) => (entry: HistoryPage['events'][number]) =>
      entry.event.type === 'item.completed' && entry.event.item.id === id
    const newest = pages[0]!.events.flatMap(({ event }) =>
      event.type === 'item.completed' ? [event.item.id] : [],
    )
    expect(await historyHas(store, THREAD, named(newest.at(-1)!))).toBe(true)
    expect(reads).toHaveBeenCalledTimes(1)
    expect(await historyHas(store, THREAD, named('ask'))).toBe(true)
    expect(await historyHas(store, THREAD, named('no such step'))).toBe(false)
    store.close()
  })

  it('never cuts between two lines that tell one compaction', async () => {
    const store = newStore()
    const item = (id: string, type: Item['type'], text: string): DomainEvent => ({
      type: 'item.completed',
      item: { id, turnId: 'big', type, status: 'completed', text, createdAt: 0 },
    })
    const steps = 200
    const events = [prompt('ask', 'big'), started('big')]
    for (let index = 0; index < steps; index += 1)
      events.push(
        item(`step-${index}`, 'command', 'x'.repeat(1_000 + index * 7)),
        item(`first-${index}`, 'notice', 'Compacted the conversation'),
        item(`again-${index}`, 'notice', 'Compacted the conversation: 168k tokens are now 21k'),
      )
    events.push(completed('big'))
    store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))

    const pages = await allPages(store, 30, { bytes: 30_000 })
    expect(pages.length).toBeGreaterThan(5)
    const lines = pages.flatMap((page) =>
      itemsOf(page.events).flatMap(({ id, type }) => (type === 'notice' ? [id] : [])),
    )
    expect(lines.filter((id) => id.startsWith('again-'))).toEqual([])
    expect(lines).toHaveLength(steps)
    store.close()
  })

  it('puts a step that goes on over a cut whole on the newer page', async () => {
    const store = newStore()
    const append = (events: DomainEvent[]) =>
      store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
    const server: Item = {
      id: 'dev-server',
      turnId: 'turn',
      type: 'command',
      status: 'started',
      command: 'pnpm dev',
      createdAt: 0,
    }
    const line = (textDelta: string): DomainEvent => ({
      type: 'item.delta',
      turnId: 'turn',
      itemId: server.id,
      textDelta,
    })
    append([prompt('ask', 'turn'), started('turn'), { type: 'item.started', item: server }])
    append([line('ready\n')])
    for (let index = 0; index < 60; index += 1)
      append([reply(`reply-${index}`, 'turn', 'x'.repeat(200)), line(`request ${index}\n`)])

    const newest = await newestPage(store, 10, { bytes: 4_000 })
    expect(newest.page.olderCursor).not.toBeNull()
    const [turnStart, running] = newest.events
    expect(turnStart!.event.type).toBe('turn.started')
    const text = `ready\n${Array.from({ length: 60 }, (_, at) => `request ${at}\n`).join('')}`
    expect(running!.event).toEqual({ type: 'item.started', item: { ...server, text } })
    await expectWholeChat(store, 10, { bytes: 4_000 }, 'a running step')
    store.close()
  })

  it('carries usage, approvals and questions that older rows left open', async () => {
    const store = newStore()
    const append = (events: DomainEvent[]) =>
      store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
    append(plainTurn(0, [usage(1), question('asked-early', 'turn-0'), usage(2)]))
    for (let index = 1; index < 36; index += 1) append(plainTurn(index))
    // Two turns that never completed: nothing closed the approval.
    append([prompt('prompt-36', 'turn-36'), started('turn-36'), approval('pending')])
    const interrupted = plainTurn(37).slice(0, -1)
    append(interrupted)
    append(plainTurn(38))
    append(plainTurn(39))
    const carry = vi.spyOn(store, 'historyCarryBefore')

    // The first read holds turns 37 to 39 exactly, so the carry comes from the index.
    const page = await newestPage(store, 2, { rows: interrupted.length + 14 })

    expect(carry).toHaveBeenCalledTimes(1)
    expect(turnsOf(page.events)).toEqual(['turn-38', 'turn-39'])
    expect(page.events.slice(0, 4).map(({ event }) => event.type)).toEqual([
      'user_input.requested',
      'usage.updated',
      'approval.requested',
      'item.completed',
    ])
    store.close()
  })

  it('carries the tasks as the newest prompt found them', async () => {
    const plan = (turnId: string, ...done: string[]): DomainEvent => ({
      type: 'plan.updated',
      turnId,
      steps: [...done.map((text) => ({ text, status: 'done' as const })), step],
    })
    const step = { text: 'Now', status: 'running' as const }
    const plansOf = ({ events }: HistoryPage) =>
      events.flatMap(({ event }) => (event.type === 'plan.updated' ? [event] : []))
    const store = newStore()
    const append = (events: DomainEvent[]) =>
      store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
    append([prompt('first', 'a'), started('a'), plan('a', 'Old'), completed('a')])
    append([prompt('second', 'b'), started('b'), plan('b', 'Old', 'New')])

    // Told on the page, it is there once.
    expect(plansOf(await newestPage(store, 10))).toEqual([
      plan('a', 'Old'),
      plan('b', 'Old', 'New'),
    ])
    // Told before it, it comes first, before the turn it is not of.
    const page = await newestPage(store, 1)
    expect(turnsOf(page.events)).toEqual(['b'])
    expect(page.events[0]!.event).toEqual(plan('a', 'Old'))
    expect(plansOf(page)).toHaveLength(2)

    // A page that begins inside the turn: the prompt is before it, too.
    append(Array.from({ length: 200 }, (_, at) => reply(`reply-${at}`, 'b', 'x'.repeat(200))))
    const part = await newestPage(store, 10, { bytes: 20_000 })
    expect(part.page.opening?.map(({ event }) => event)).toEqual([prompt('second', 'b')])
    expect(part.events[0]!.event).toEqual(plan('a', 'Old'))
    const older = await readHistoryPage(store, THREAD, {
      before: decodeHistoryCursor(THREAD, part.page.olderCursor!),
      turnLimit: 1,
    })
    expect(older.events[0]!.event).not.toEqual(plan('a', 'Old'))

    // A prompt into the turn, then many turns the agent began by itself: it is far before the page.
    append([prompt('third', 'b'), reply('so', 'b'), completed('b')])
    for (let index = 0; index < 40; index += 1)
      append([
        started(`own-${index}`),
        reply(`own-reply-${index}`, `own-${index}`),
        plan(`own-${index}`, 'Old', 'New', `Own ${index}`),
        completed(`own-${index}`),
      ])
    const far = await newestPage(store, 10)
    expect(turnsOf(far.events)).toHaveLength(10)
    expect(far.events[0]!.event).toEqual(plan('b', 'Old', 'New'))
    expect(plansOf(far)).toHaveLength(2)
    store.close()
  })

  it('reads nothing before the page for a chat whose agent keeps no tasks', async () => {
    const store = newStore()
    const turns = (from: number, more: (turn: string) => DomainEvent[] = () => []) => {
      for (let index = from; index < from + 60; index += 1) {
        const turn = `own-${index}`
        store.appendBatchWithSerializedEvents(
          [started(turn), reply(`reply-${index}`, turn), ...more(turn), completed(turn)].map(
            (event) => ({ threadId: THREAD, event }),
          ),
        )
      }
    }
    store.append(THREAD, prompt('only', 'own-0'))
    turns(0)
    const reads = vi.spyOn(store, 'historyRowsFrom')
    const before = async () => {
      reads.mockClear()
      const page = await newestPage(store, 10)
      const first = page.events.find(({ event }) => event.type === 'turn.started')!.seq!
      return reads.mock.calls.filter(([, , range]) => range.before <= first).length
    }
    expect(await before()).toBe(0)
    // With tasks the prompt is looked for, to know which of them it found finished.
    turns(60, (turn) => [
      { type: 'plan.updated', turnId: turn, steps: [{ text: 'Now', status: 'running' }] },
    ])
    expect(await before()).toBeGreaterThan(0)
    store.close()
  })

  it('carries the context reading the rows before the page end with', async () => {
    const store = newStore()
    const append = (events: DomainEvent[]) =>
      store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
    const reading = contextReading(40_000, 200_000)
    append(plainTurn(0, [usage(1), reading]))
    for (let index = 1; index < 37; index += 1) append(plainTurn(index))
    // The page's usage reports carry no context window.
    for (const index of [37, 38, 39]) append(plainTurn(index, [usage(index)]))

    const page = await newestPage(store, 2)
    expect(page.events.map(({ event }) => event)).toContainEqual(reading)
    store.close()
  })

  it("keeps each turn's token counts when every turn ends with a context reading", async () => {
    // As Claude Code reports a turn: its own counts, then a context reading with none.
    const store = newStore()
    const append = (events: DomainEvent[]) =>
      store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
    for (let index = 0; index < 40; index += 1)
      append(plainTurn(index, [usage(index + 1), contextReading(30_000 + index, 1_000_000)]))

    for (const rows of [1, 9, 64]) {
      const page = await newestPage(store, 2, { rows })
      const reports = page.events.flatMap(({ event }) =>
        event.type === 'usage.updated' ? [event.usage] : [],
      )
      // The page's two turns keep their own counts, and only the last reading stays.
      expect(reports.map((report) => report.inputTokens).slice(-3)).toEqual([39, 40, 0])
      expect(reports.filter((report) => report.contextWindow).at(-1)?.totalTokens).toBe(30_039)
    }
    store.close()
  })

  it('indexes a thread another build wrote to before it reads a page', async () => {
    const location = fileLocation()
    let store = newStore(location)
    // One transaction on the file database, not one per event: on a busy Windows runner the
    // per-event commits alone ran past the 20 s limit (CI 42109425713).
    store.appendBatchWithSerializedEvents(
      Array.from({ length: 30 }, (_, index) => plainTurn(index))
        .flat()
        .map((event) => ({ threadId: THREAD, event })),
    )
    store.close()

    // An older build appends without indexing; the next start notices. One transaction: this
    // raw connection syncs every commit to disk, and the hosted Windows runner ran this test
    // for 14 s of its 20 s limit. The rows are the same as with one commit per event.
    const raw = new DatabaseSync(location)
    const insert = raw.prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, 0, ?)`)
    raw.exec('BEGIN')
    for (const event of plainTurn(30)) insert.run(THREAD, JSON.stringify(event))
    raw.exec('COMMIT')
    raw.close()
    store = new Store(location)
    expect(store.historyIndexed(THREAD)).toBe(false)
    expect(store.unindexedHistories()).toEqual([THREAD])
    expect(turnsOf((await newestPage(store, 2)).events)).toEqual(['turn-29', 'turn-30'])
    expect(store.historyIndexed(THREAD)).toBe(true)
    expect(store.unindexedHistories()).toEqual([])
    store.close()
  })

  it('keeps a turn that ended turns later on one page with the turns between', async () => {
    const store = newStore()
    const append = (events: DomainEvent[]) =>
      store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
    for (let index = 0; index < 21; index += 1) append(plainTurn(index))
    const tool: Item = {
      id: 'slow-tool',
      turnId: 'turn-21',
      type: 'command',
      status: 'started',
      command: 'pnpm build',
      createdAt: 21,
    }
    // Turn 21 reports its end two turns later; its tool finishes then too.
    append(plainTurn(21, [{ type: 'item.started', item: tool }]).slice(0, -1))
    append(plainTurn(22))
    append(
      plainTurn(23, [
        { type: 'item.completed', item: { ...tool, status: 'completed', exitCode: 0 } },
        completed('turn-21'),
      ]),
    )
    append(plainTurn(24))
    append(plainTurn(25))

    for (const turnLimit of [3, 4])
      for (let rows = 1; rows <= 40; rows += 1)
        expect(turnsOf((await newestPage(store, turnLimit, { rows })).events)).toEqual([
          'turn-21',
          'turn-22',
          'turn-23',
          'turn-24',
          'turn-25',
        ])
    store.close()
  })

  it("shows a turn's change with the turn, also when it was told turns later", async () => {
    const store = newStore()
    const append = (events: DomainEvent[]) =>
      store.appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
    const change = (turnId: string, diff: string): DomainEvent => ({
      type: 'diff.updated',
      turnId,
      diff,
    })
    for (let index = 0; index < 12; index += 1)
      append(plainTurn(index, [change(`turn-${index}`, `diff ${index}`)]))
    // Undone after newer turns ran, too far back for one small page to reach.
    append([change('turn-1', '')])

    const pages = await allPages(store, 2, { bytes: 1_500 })
    const changes = pages.map(({ events }) =>
      events.flatMap(({ event }) =>
        event.type === 'diff.updated' ? [[event.turnId, event.diff]] : [],
      ),
    )
    expect(changes.flat().filter(([turn]) => turn === 'turn-1')).toEqual([['turn-1', '']])
    expect(changes.flat()).toHaveLength(12)
    store.close()
  })

  it('stays whole across unreadable rows, restores and retired provider rows', async () => {
    const location = fileLocation()
    const store = newStore(location)
    // One transaction per fixture step on the file database. Every commit here rewrites
    // about 25 index pages in the WAL, and the hosted Windows runner turned 123 batches of
    // 16 rows into a 29 s run (CI 45575513422) for a test that takes 0.5 s locally. The
    // rows, their order and every case below are the same as with small batches.
    writeSession(store, 7, true)
    const raw = new DatabaseSync(location)
    const insert = raw.prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, 0, ?)`)
    insert.run(THREAD, '{"type":')
    writeSession(store, 8, true)
    insert.run(THREAD, '{"type":"item.completed"}')
    raw.close()
    const check = async (step: string) => {
      const whole = itemsOf(compactHistoryReplay(store.history(THREAD)))
      for (const bytes of [8_000, 1_000_000])
        await expectWholeChat(store, 3, { bytes }, step, whole)
    }
    await check('unreadable rows')

    const middle = store.history(THREAD).at(-120)!.seq
    const token = store.saveRestoreUndo(THREAD, middle, 'checkpoint')
    await check('a restore')
    store.applyRestoreUndo(THREAD, token)
    await check('its undo')
    store.saveRestoreUndo(THREAD, middle, 'checkpoint')
    writeSession(store, 9, true)
    await check('a restored chat that went on')

    const provider = (key: string, event: DomainEvent) => ({ key, event })
    // Saved by the provider after the restore, so the merge imports it.
    const savedAt = Date.now() + 1
    expect(
      store.mergeProviderHistory(THREAD, 'one', [
        provider('a', started('provider-1', savedAt)),
        provider('b', reply('provider-reply', 'provider-1')),
        provider('c', completed('provider-1')),
      ]),
    ).toBe(true)
    expect(
      store.mergeProviderHistory(THREAD, 'two', [provider('a', started('provider-1', savedAt))]),
    ).toBe(true)
    store.appendBatchWithSerializedEvents(
      Array.from({ length: 30 }, (_, index) => plainTurn(100 + index))
        .flat()
        .map((event) => ({ threadId: THREAD, event })),
    )
    await check('retired provider rows')
    store.close()
  })
})

describe('the history index', () => {
  it.each(['one at a time', 'in batches'])(
    'names each turn and item by its first row when rows arrive %s',
    (mode) => {
      const store = newStore()
      const events: DomainEvent[] = [
        prompt('prompt', 'turn'),
        started('turn'),
        { type: 'item.delta', turnId: 'turn', itemId: 'early', textDelta: 'a' },
        { type: 'item.delta', turnId: 'turn', itemId: 'early', textDelta: 'b' },
        // Another item's delta between them starts a new run.
        { type: 'item.delta', turnId: 'other', itemId: 'side', textDelta: 'c' },
        { type: 'item.delta', turnId: 'turn', itemId: 'early', textDelta: 'd' },
        reply('early', 'turn', 'abd'),
      ]
      const seqs =
        mode === 'one at a time'
          ? events.map((event) => store.append(THREAD, event))
          : store
              .appendBatchWithSerializedEvents(events.map((event) => ({ threadId: THREAD, event })))
              .map(({ seq }) => seq)

      expect(
        store.historyKeyFirstSeqs(THREAD, [
          't:turn',
          't:other',
          'i:prompt',
          'i:early',
          'i:side',
          'i:missing',
        ]),
      ).toEqual(
        new Map([
          ['t:turn', seqs[0]],
          ['t:other', seqs[4]],
          ['i:prompt', seqs[0]],
          ['i:early', seqs[2]],
          ['i:side', seqs[4]],
        ]),
      )
      store.close()
    },
  )

  it.each(['one at a time', 'in batches'])(
    'writes the keys of two items streaming in turns once each when rows arrive %s',
    (mode) => {
      const store = newStore()
      const turn = store.append(THREAD, started('turn'))
      const delta = (index: number): DomainEvent => ({
        type: 'item.delta',
        turnId: 'turn',
        itemId: index % 2 === 0 ? 'reasoning' : 'answer',
        textDelta: `${index}.`,
      })
      const statement = Object.getPrototypeOf(new DatabaseSync(':memory:').prepare('SELECT 1'))
      const exec = vi.spyOn(DatabaseSync.prototype, 'exec')
      const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
      const run = vi.spyOn(statement as { run: () => unknown }, 'run')
      let seqs: number[]
      try {
        seqs = Array.from({ length: 200 }, (_, index) =>
          mode === 'one at a time'
            ? store.append(THREAD, delta(index))
            : store.appendBatchWithSerializedEvents([{ threadId: THREAD, event: delta(index) }])[0]!
                .seq,
        )
        const transactions = exec.mock.calls.filter(([sql]) => sql === 'BEGIN IMMEDIATE')
        expect(transactions).toHaveLength(mode === 'one at a time' ? 2 : 200)
        expect(prepare).not.toHaveBeenCalled()
        // 200 rows, each item's turn and item keys once, and the turn's place in the order.
        expect(run).toHaveBeenCalledTimes(205)
      } finally {
        exec.mockRestore()
        prepare.mockRestore()
        run.mockRestore()
      }

      expect(store.historyKeyFirstSeqs(THREAD, ['t:turn', 'i:reasoning', 'i:answer'])).toEqual(
        new Map([
          ['t:turn', turn],
          ['i:reasoning', seqs[0]],
          ['i:answer', seqs[1]],
        ]),
      )
      expect(store.history(THREAD).slice(1)).toEqual(
        seqs.map((seq, index) => ({ seq, event: delta(index) })),
      )
      store.close()
    },
  )

  it('indexes interleaved items again after a restore removed their rows', () => {
    const store = newStore()
    const turn = store.append(THREAD, started('turn'))
    const delta = (itemId: string): DomainEvent => ({
      type: 'item.delta',
      turnId: 'turn',
      itemId,
      textDelta: itemId,
    })
    for (const itemId of ['a', 'b', 'a', 'b']) store.append(THREAD, delta(itemId))
    store.saveRestoreUndo(THREAD, turn, 'c'.repeat(40))
    const b = store.append(THREAD, delta('b'))
    const a = store.append(THREAD, delta('a'))

    expect(store.historyKeyFirstSeqs(THREAD, ['t:turn', 'i:a', 'i:b'])).toEqual(
      new Map([
        ['t:turn', turn],
        ['i:a', a],
        ['i:b', b],
      ]),
    )
    store.close()
  })

  it('says why an event could not be written when SQLite rolled it back by itself', () => {
    const { store, db } = storeWithHandle(fileLocation())
    db.exec(
      `CREATE TEMP TRIGGER fail_event BEFORE INSERT ON main.usage_events
       BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`,
    )
    expect(() => store.append(THREAD, usage(1))).toThrow('database or disk is full')
    db.exec('DROP TRIGGER fail_event')
    expect(store.append(THREAD, usage(1))).toBeGreaterThan(0)
    store.close()
  })

  it('indexes interleaved items again after SQLite rolled a window back by itself', () => {
    const location = fileLocation()
    const { store, db } = storeWithHandle(location)
    const turn = store.append(THREAD, started('turn'))
    const delta = (itemId: string): DomainEvent => ({
      type: 'item.delta',
      turnId: 'turn',
      itemId,
      textDelta: itemId,
    })
    // SQLite rolls a whole transaction back itself on a full disk or an I/O error.
    db.exec(
      `CREATE TEMP TRIGGER fail_window BEFORE INSERT ON main.usage_events
       BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`,
    )
    expect(() =>
      store.appendBatchWithSerializedEvents(
        [delta('a'), delta('b'), usage(1)].map((event) => ({ threadId: THREAD, event })),
      ),
    ).toThrow('database or disk is full')
    db.exec('DROP TRIGGER fail_window')
    const a = store.append(THREAD, delta('a'))
    const b = store.append(THREAD, delta('b'))
    const indexed = (reader: Store) => ({
      rows: reader.history(THREAD).map(({ seq }) => seq),
      keys: reader.historyKeyFirstSeqs(THREAD, ['t:turn', 'i:a', 'i:b']),
    })
    const expected = {
      rows: [turn, a, b],
      keys: new Map([
        ['t:turn', turn],
        ['i:a', a],
        ['i:b', b],
      ]),
    }

    expect(indexed(store)).toEqual(expected)
    store.close()
    const reopened = new Store(location)
    expect(indexed(reopened)).toEqual(expected)
    reopened.close()
  })

  it('indexes the items of a new chat that took the id of a deleted one', () => {
    const store = newStore()
    const delta = (itemId: string): DomainEvent => ({
      type: 'item.delta',
      turnId: 'turn',
      itemId,
      textDelta: itemId,
    })
    store.append(THREAD, started('turn'))
    store.append(THREAD, delta('a'))
    store.beginThreadDelete(THREAD, { keepSessionOut: true })
    // A frame buffered before the delete reaches the store after it.
    store.append(THREAD, delta('a'))
    store.addThread({ id: THREAD, projectPath: '/repo', provider: 'codex', title: 'Again' })
    const b = store.append(THREAD, delta('b'))
    const a = store.append(THREAD, delta('a'))

    expect(store.history(THREAD).map(({ seq }) => seq)).toEqual([b, a])
    expect(store.historyKeyFirstSeqs(THREAD, ['t:turn', 'i:a', 'i:b'])).toEqual(
      new Map([
        ['t:turn', b],
        ['i:a', a],
        ['i:b', b],
      ]),
    )
    store.close()
  })

  it('indexes the next deltas of interleaved items after a rolled back window', () => {
    const store = newStore()
    store.append(THREAD, started('turn'))
    store.append(THREAD, { type: 'item.delta', turnId: 'turn', itemId: 'a', textDelta: 'x' })
    expect(() =>
      store.appendBatchWithSerializedEvents([
        {
          threadId: THREAD,
          event: { type: 'item.delta', turnId: 'turn', itemId: 'b', textDelta: 'x' },
        },
        { threadId: 'missing-thread', event: usage(1) },
      ]),
    ).toThrow()
    const b = store.append(THREAD, {
      type: 'item.delta',
      turnId: 'turn',
      itemId: 'b',
      textDelta: 'y',
    })

    expect(store.historyKeyFirstSeqs(THREAD, ['i:b'])).toEqual(new Map([['i:b', b]]))
    store.close()
  })

  it('indexes the next delta of a run whose first delta was rolled back', () => {
    const store = newStore()
    store.append(THREAD, started('turn'))
    expect(() =>
      store.appendBatchWithSerializedEvents([
        {
          threadId: THREAD,
          event: { type: 'item.delta', turnId: 'turn', itemId: 'a', textDelta: 'x' },
        },
        // Usage rows reference their thread; this one fails the whole batch.
        { threadId: 'missing-thread', event: usage(1) },
      ]),
    ).toThrow()
    const seq = store.append(THREAD, {
      type: 'item.delta',
      turnId: 'turn',
      itemId: 'a',
      textDelta: 'y',
    })

    expect(store.historyKeyFirstSeqs(THREAD, ['i:a'])).toEqual(new Map([['i:a', seq]]))
    store.close()
  })

  it('drops the complete mark of threads another build wrote to', () => {
    const location = fileLocation()
    const store = newStore(location)
    store.addThread({ id: 'quiet', projectPath: '/repo', provider: 'codex', title: 'Quiet' })
    for (const event of plainTurn(0)) store.append(THREAD, event)
    for (const event of plainTurn(0)) store.append('quiet', event)
    store.close()

    const reopened = new Store(location)
    expect(reopened.historyIndexed(THREAD)).toBe(true)
    reopened.close()

    const raw = new DatabaseSync(location)
    raw
      .prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, 0, ?)`)
      .run(THREAD, JSON.stringify(started('written-elsewhere')))
    raw.close()

    const afterOtherBuild = new Store(location)
    expect(afterOtherBuild.historyIndexed(THREAD)).toBe(false)
    expect(afterOtherBuild.historyIndexed('quiet')).toBe(true)
    afterOtherBuild.close()
  })

  describe('rows written after the last clean close', () => {
    /** A database whose last close recorded every row, and the store's next start. */
    function reopenAfter(extraRows: Array<{ threadId: string; count: number }>) {
      const location = fileLocation()
      const store = newStore(location)
      for (const id of ['quiet', 'busy']) {
        store.addThread({ id, projectPath: '/repo', provider: 'codex', title: id })
      }
      for (let turn = 0; turn < 8; turn += 1) {
        for (const event of plainTurn(turn)) store.append(THREAD, event)
      }
      for (const event of plainTurn(0)) store.append('quiet', event)
      for (const event of plainTurn(0)) store.append('busy', event)
      store.close()
      const raw = new DatabaseSync(location)
      const insert = raw.prepare(`INSERT INTO events (thread_id, at, payload) VALUES (?, 0, ?)`)
      // One transaction: each row on its own flushed the log to disk, and forty-one flushes
      // ran this test past 20 s on a busy Windows runner. The rows on disk are the same.
      raw.exec('BEGIN')
      for (const { threadId, count } of extraRows) {
        for (let row = 0; row < count; row += 1) {
          insert.run(threadId, JSON.stringify(started(`elsewhere-${row}`)))
        }
      }
      raw.exec('COMMIT')
      const statement = Object.getPrototypeOf(raw.prepare('SELECT 1')) as {
        run: (...args: unknown[]) => unknown
      }
      const run = vi.spyOn(statement, 'run')
      let sources: string[]
      let indexed: Record<string, boolean>
      try {
        const reopened = new Store(location)
        sources = run.mock.contexts.map((context) => (context as { sourceSQL: string }).sourceSQL)
        indexed = Object.fromEntries(
          [THREAD, 'quiet', 'busy'].map((id) => [id, reopened.historyIndexed(id)]),
        )
        reopened.close()
      } finally {
        run.mockRestore()
      }
      const cleared = sources.find((sql) =>
        /DELETE FROM history_keys WHERE key = \? AND thread_id IN/.test(sql),
      )
      try {
        return {
          indexed,
          plan: cleared
            ? (raw.prepare(`EXPLAIN QUERY PLAN ${cleared}`).all() as Array<{ detail: string }>)
                .map(({ detail }) => detail)
                .join(' | ')
            : 'not run',
        }
      } finally {
        raw.close()
      }
    }

    it('reads only the rows after the watermark for a short gap', () => {
      const { plan, indexed } = reopenAfter([{ threadId: 'busy', count: 1 }])
      expect(indexed).toEqual({ [THREAD]: true, quiet: true, busy: false })
      expect(plan).toContain('SEARCH events USING INTEGER PRIMARY KEY (rowid>?)')
      expect(plan).not.toContain('events_by_thread')
    })

    it('walks the thread index once for a broad gap and clears the same marks', () => {
      const { plan, indexed } = reopenAfter([
        { threadId: 'busy', count: 40 },
        { threadId: THREAD, count: 1 },
      ])
      expect(indexed).toEqual({ [THREAD]: false, quiet: true, busy: false })
      expect(plan).toContain('SCAN events USING COVERING INDEX events_by_thread')
    })
  })

  it.each(['deleted', 'cleaned up'])('forgets a %s thread', (removal) => {
    const store = newStore()
    for (const event of plainTurn(0)) store.append(THREAD, event)
    if (removal === 'deleted') store.deleteThread(THREAD)
    else {
      store.closeThread(THREAD)
      store.pruneHistory(Date.now() + 1, path.join(path.dirname(fileLocation()), 'archive.json'))
    }

    expect(store.historyIndexed(THREAD)).toBe(false)
    expect(store.historyKeyFirstSeqs(THREAD, ['t:turn-0'])).toEqual(new Map())
    expect(store.historyCarryBefore(THREAD, Number.MAX_SAFE_INTEGER)).toEqual({
      approvals: new Map(),
      userInputs: new Map(),
    })
    store.close()
  })
})

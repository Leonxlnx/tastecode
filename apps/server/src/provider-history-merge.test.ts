import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { readHistoryAfter, readHistoryPage } from './history-tail.js'
import { importedEvents } from './provider-history.js'
import { SUBAGENTS_FINISHED_LINE_ONCE } from './provider-session.js'
import { SUBAGENT_WAKE_END } from './subagent-broker.js'
import { Store, type ProviderHistoryEntry } from './store.js'

const THREAD = 'external:codex:native'
const WHOLE = { bytes: 100_000_000, rows: 128 }
const stores: Store[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function newStore(): Store {
  const store = new Store(':memory:')
  stores.push(store)
  store.addProject('/repo')
  store.addThread({ id: THREAD, projectPath: '/repo', provider: 'codex', title: 'Imported' })
  return store
}

type Turn = { id: string; at: number; steps: DomainEvent[]; ended: boolean; diff?: string }

const step = (
  id: string,
  turnId: string,
  text: string,
  role?: 'user' | 'assistant',
): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId,
    ...(role ? { type: 'message', role } : { type: 'command', command: 'pnpm test' }),
    status: 'completed',
    text,
    createdAt: 1,
  },
})
const usage = (tokens: number, counted: boolean): DomainEvent => ({
  type: 'usage.updated',
  usage: {
    inputTokens: counted ? tokens : 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: tokens,
    ...(counted ? {} : { contextWindow: 200_000 }),
  },
})

const eventsOf = (turns: readonly Turn[]): DomainEvent[] =>
  turns.flatMap((turn): DomainEvent[] => [
    {
      type: 'turn.started',
      turn: { id: turn.id, threadId: 'native', status: 'running', createdAt: turn.at },
    },
    ...turn.steps,
    ...(turn.diff === undefined
      ? []
      : [{ type: 'diff.updated' as const, turnId: turn.id, diff: turn.diff }]),
    ...(turn.ended
      ? [{ type: 'turn.completed' as const, turnId: turn.id, status: 'completed' as const }]
      : []),
  ])

/** The rows ProviderHistory merges, made anew as each of its reads does. */
const entriesOf = (turns: readonly Turn[]): ProviderHistoryEntry[] =>
  importedEvents(structuredClone(eventsOf(turns)), THREAD, [])

type Shown = {
  items: Array<[string, string | undefined]>
  ended: string[]
  diffs: Array<[string, string]>
  tokens: number
}

/** What a window makes of the events it is given: it adds, changes and counts, in that order. */
function show(events: readonly { event: DomainEvent }[], from?: Shown): Shown {
  const items = new Map(from?.items)
  const ended = new Set(from?.ended)
  const diffs = new Map(from?.diffs)
  let tokens = from?.tokens ?? 0
  for (const { event } of events) {
    if (event.type === 'item.completed') items.set(event.item.id, event.item.text)
    else if (event.type === 'turn.completed') ended.add(event.turnId)
    else if (event.type === 'diff.updated') diffs.set(event.turnId, event.diff)
    else if (event.type === 'usage.updated') tokens += event.usage.inputTokens
  }
  return { items: [...items], ended: [...ended].sort(), diffs: [...diffs].sort(), tokens }
}

const page = async (store: Store) => readHistoryPage(store, THREAD, { turnLimit: 100_000 }, WHOLE)

/** A window that has the chat open: it reads what is new, or all of it after a rewrite. */
class Window {
  shown: Shown | undefined
  resets = 0
  #cursor = 0

  constructor(private readonly store: Store) {}

  async read(): Promise<void> {
    if (this.shown && !this.store.historyRewrittenAfter(THREAD, this.#cursor)) {
      const tail = (await readHistoryAfter(this.store, THREAD, this.#cursor, WHOLE))!
      this.shown = show(tail, this.shown)
    } else {
      if (this.shown) this.resets += 1
      this.shown = show((await page(this.store)).events)
    }
    this.#cursor = this.store.lastSeq(THREAD)
  }
}

function mulberry32(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

describe('reading a saved session again', () => {
  it.each(Array.from({ length: 12 }, (_, seed) => seed))(
    'shows what the provider saved, also in a window that follows along (seed %i)',
    async (seed) => {
      const random = mulberry32(seed)
      const pick = (count: number) => Math.floor(random() * count)
      let made = 0
      const turns: Turn[] = []
      const newTurn = (at: number): Turn => {
        const id = `turn-${++made}`
        return { id, at, steps: [step(`${id}-prompt`, id, `Do ${id}`, 'user')], ended: true }
      }
      const newStep = (turn: Turn): DomainEvent =>
        random() < 0.2
          ? usage(1 + pick(50), random() < 0.5)
          : step(`step-${++made}`, turn.id, `output ${made}`)
      for (let index = 0; index < 3; index += 1) turns.push(newTurn(1000 * (index + 1)))

      const store = newStore()
      const window = new Window(store)
      for (let revision = 0; revision < 40; revision += 1) {
        for (let changes = pick(4); changes >= 0; changes -= 1) {
          const last = turns.at(-1)!
          const any = turns[pick(turns.length)]!
          switch (pick(12)) {
            case 0:
              last.ended = true
              turns.push({ ...newTurn(last.at + 1000), ended: false })
              break
            case 1:
              last.ended = !last.ended
              break
            case 2:
              any.diff = `change ${++made}`
              break
            case 3: {
              const at = pick(any.steps.length)
              const event = any.steps[at]!
              if (event.type === 'item.completed')
                any.steps[at] = { ...event, item: { ...event.item, text: `again ${++made}` } }
              break
            }
            case 4:
              any.steps.splice(1 + pick(any.steps.length), 0, newStep(any))
              break
            case 5:
              if (any.steps.length > 2) any.steps.splice(1 + pick(any.steps.length - 1), 1)
              break
            case 6: {
              // A turn of another file of the session, found later than those after it.
              const at = pick(turns.length)
              turns.splice(at, 0, newTurn(((turns[at - 1]?.at ?? 0) + turns[at]!.at) / 2))
              break
            }
            case 7:
              if (turns.length > 3) turns.pop()
              break
            default:
              last.steps.push(newStep(last))
          }
        }
        const entries = entriesOf(turns)
        if (revision % 2 === 0) store.mergeProviderHistory(THREAD, `r${revision}`, entries)
        else {
          const merged = await store.mergeProviderHistoryInSlices(THREAD, `r${revision}`, entries, {
            proceed: () => true,
          })
          expect(merged.finished).toBe(true)
        }
        await window.read()

        const once = newStore()
        once.mergeProviderHistory(THREAD, 'once', entries)
        const expected = show((await page(once)).events)
        expect(show((await page(store)).events)).toEqual(expected)
        expect(window.shown).toEqual(expected)
        const saved = entries.flatMap(({ event }) =>
          event.type === 'item.completed' ? [event.item.id] : [],
        )
        expect(expected.items.map(([id]) => id)).toEqual(saved)
        stores.pop()!.close()
      }
      expect(store.mergeProviderHistory(THREAD, 'same', entriesOf(turns))).toBe(false)
    },
  )

  it.each(Array.from({ length: 12 }, (_, seed) => seed))(
    'keeps the turns before the part that was read, and follows that part (seed %i)',
    async (seed) => {
      const random = mulberry32(100 + seed)
      const pick = (count: number) => Math.floor(random() * count)
      let made = 0
      const newTurn = (at: number, ended: boolean): Turn => {
        const id = `turn-${++made}`
        return { id, at, steps: [step(`${id}-prompt`, id, `Do ${id}`, 'user')], ended }
      }
      const turns = [1, 2, 3].map((at) => newTurn(at * 1000, true))
      const store = newStore()
      const window = new Window(store)
      const rows = {}
      // The oldest turn was found last, so its rows come after those of the others.
      store.mergeProviderHistory(THREAD, 'newer', entriesOf(turns.slice(1)))
      store.mergeProviderHistory(THREAD, 'first', entriesOf(turns))
      await window.read()
      for (let revision = 0; revision < 40; revision += 1) {
        // The next read goes on from one of the newest turns, and nothing before it changes.
        const from = Math.max(0, turns.length - 1 - pick(2))
        const named = new Set(turns.slice(from).map(({ id }) => `import:${id}`))
        for (let changes = pick(4); changes >= 0; changes -= 1) {
          const last = turns.at(-1)!
          const any = turns[from + pick(turns.length - from)]!
          switch (pick(8)) {
            case 0:
              last.ended = true
              turns.push(newTurn(last.at + 1000, false))
              break
            case 1:
              last.ended = !last.ended
              break
            case 2:
              any.diff = `change ${++made}`
              break
            case 3:
              if (any.steps.length > 2) any.steps.splice(1 + pick(any.steps.length - 1), 1)
              break
            case 4:
              // Also the one it goes on from, and then every turn it has is a new one.
              turns.pop()
              if (turns.length <= from) turns.push(newTurn((from + 1) * 1000 + revision, false))
              break
            case 5:
              any.steps.push(usage(1 + pick(50), random() < 0.5))
              break
            default:
              any.steps.push(step(`step-${++made}`, any.id, `output ${made}`))
          }
        }
        for (const { id } of turns.slice(from)) named.add(`import:${id}`)
        const merged = await store.mergeProviderHistoryInSlices(
          THREAD,
          `r${revision}`,
          entriesOf(turns.slice(from)),
          { part: { turns: named, cut: new Set(), rows }, proceed: () => true },
        )
        expect(merged.finished).toBe(true)
        await window.read()

        const once = newStore()
        once.mergeProviderHistory(THREAD, 'once', entriesOf(turns))
        const expected = show((await page(once)).events)
        expect(show((await page(store)).events)).toEqual(expected)
        expect(window.shown).toEqual(expected)
        stores.pop()!.close()
      }
      expect(store.mergeProviderHistory(THREAD, 'whole', entriesOf(turns))).toBe(false)
    },
  )

  it('keeps the oldest steps of a turn when a read holds only its newest ones', async () => {
    const store = newStore()
    const steps = Array.from({ length: 6 }, (_, at) => step(`step-${at}`, 'long', `output ${at}`))
    const turn = (shown: DomainEvent[]): Turn => ({
      id: 'long',
      at: 1000,
      steps: shown,
      ended: false,
    })
    store.mergeProviderHistory(THREAD, 'whole', entriesOf([turn(steps.slice(0, 5))]))
    await store.mergeProviderHistoryInSlices(THREAD, 'part', entriesOf([turn(steps.slice(3))]), {
      part: { turns: new Set(), cut: new Set(['import:long']) },
      proceed: () => true,
    })
    expect(show((await page(store)).events).items.map(([, text]) => text)).toEqual(
      steps.map((_, at) => `output ${at}`),
    )
  })

  it('leaves a chat alone whose ended commands only have another time limit or purpose now', () => {
    const store = newStore()
    const read = (timeoutMs?: number, answer = 'ok', purpose?: string) => {
      const steps = [step('ask', 'turn', 'Test it', 'user'), step('test', 'turn', answer)]
      const ran = steps[1]!
      if (timeoutMs && ran.type === 'item.completed') ran.item.timeoutMs = timeoutMs
      if (purpose && ran.type === 'item.completed') ran.item.purpose = purpose
      const revision = `${timeoutMs}${answer}${purpose}`
      return store.mergeProviderHistory(
        THREAD,
        revision,
        entriesOf([{ id: 'turn', at: 1, steps, ended: true }]),
      )
    }
    read(120_000)
    store.append(THREAD, {
      type: 'turn.started',
      turn: { id: 'own', threadId: THREAD, status: 'running', createdAt: 2 },
    })
    store.append(THREAD, { type: 'turn.completed', turnId: 'own', status: 'completed' })
    const last = store.lastSeq(THREAD)
    // This reader no longer assumes a limit nobody named.
    expect(read()).toBe(false)
    // This one reads what each command was for.
    expect(read(undefined, 'ok', 'Run the tests')).toBe(false)
    expect(store.lastSeq(THREAD)).toBe(last)
    expect(store.latestTurnState(THREAD)).toMatchObject({ turnId: 'own', status: 'completed' })
    // What it printed still counts.
    expect(read(undefined, '1 failed')).toBe(true)
  })

  it('looks its rows up again when something else changed them between two parts', async () => {
    const store = newStore()
    const turns = ['one', 'two', 'three'].map((id, at): Turn => ({
      id,
      at: (at + 1) * 1000,
      steps: [step(`${id}-prompt`, id, `Do ${id}`, 'user'), step(`${id}-step`, id, id)],
      ended: true,
    }))
    store.mergeProviderHistory(THREAD, 'whole', entriesOf(turns))
    const all = show((await page(store)).events)
    const kept = new Set<string>()
    const rows = {}
    for (const [at, turn] of turns.entries()) {
      const entries = entriesOf([turn])
      const until = turns[at + 1]?.at
      await store.mergeProviderHistoryInSlices(THREAD, 'again', entries, {
        part: {
          turns: new Set([`import:${turn.id}`]),
          cut: new Set(),
          reading: { kept, from: turn.at, until },
          rows,
        },
        proceed: () => true,
      })
      for (const { key } of entries) kept.add(key)
      // Takes the last turn out of the chat, which the last part has again.
      if (at === 0) store.mergeProviderHistory(THREAD, 'other', entriesOf(turns.slice(0, 2)))
    }
    expect(show((await page(store)).events)).toEqual(all)
  })

  it('leaves a chat alone whose line for finished subagents was only worded otherwise', () => {
    const store = newStore()
    const woken = `Syntax: sub-agents you started earlier finished without you reading their results.\n\nDone${SUBAGENT_WAKE_END}`
    const entries = entriesOf([
      {
        id: 'turn',
        at: 1,
        steps: [step('woken', 'turn', woken, 'user'), step('test', 'turn', 'ok')],
        ended: true,
      },
    ])
    const line = entries.find(({ key }) => key === 'item:import:woken')
    if (line?.event.type !== 'item.completed') throw new Error('no line')
    expect(line.event.item).toMatchObject({ type: 'notice', text: 'Sub-agents finished' })
    const before = { ...line.event.item, text: SUBAGENTS_FINISHED_LINE_ONCE }
    store.mergeProviderHistory(
      THREAD,
      'before',
      entries.map((entry) =>
        entry === line ? { ...entry, event: { type: 'item.completed', item: before } } : entry,
      ),
    )
    store.append(THREAD, {
      type: 'turn.started',
      turn: { id: 'own', threadId: THREAD, status: 'running', createdAt: 2 },
    })
    store.append(THREAD, { type: 'turn.completed', turnId: 'own', status: 'failed' })
    const last = store.lastSeq(THREAD)
    expect(store.mergeProviderHistory(THREAD, 'now', entries)).toBe(false)
    expect(store.lastSeq(THREAD)).toBe(last)
    expect(store.latestTurnState(THREAD)).toMatchObject({ turnId: 'own', status: 'failed' })
  })

  it('leaves a chat alone whose signed-out error only names the settings page as it is now', () => {
    const store = newStore()
    const read = (text: string) => {
      const failed: DomainEvent = {
        type: 'item.completed',
        item: { id: 'why', turnId: 'turn', type: 'error', status: 'completed', text, createdAt: 1 },
      }
      const steps = [step('ask', 'turn', 'Test it', 'user'), failed]
      return store.mergeProviderHistory(
        THREAD,
        text,
        entriesOf([{ id: 'turn', at: 1, steps, ended: true }]),
      )
    }
    read('Claude Code is signed out. Sign in again in Settings › Agents.')
    store.append(THREAD, {
      type: 'turn.started',
      turn: { id: 'own', threadId: THREAD, status: 'running', createdAt: 2 },
    })
    store.append(THREAD, { type: 'turn.completed', turnId: 'own', status: 'failed' })
    const last = store.lastSeq(THREAD)
    expect(read('Claude Code is signed out. Sign in again in Settings › Accounts.')).toBe(false)
    expect(store.lastSeq(THREAD)).toBe(last)
    expect(store.latestTurnState(THREAD)).toMatchObject({ turnId: 'own', status: 'failed' })
    // Any other error is news.
    expect(read('Claude is overloaded right now. Try again in a few minutes.')).toBe(true)
  })

  it('counts the tokens a report says now, not those it said before', () => {
    const store = newStore()
    const turn = (tokens: number): Turn => ({
      id: 'turn-1',
      at: 1000,
      steps: [step('prompt', 'turn-1', 'Do it', 'user'), usage(tokens, true)],
      ended: true,
    })
    store.mergeProviderHistory(THREAD, '1', entriesOf([turn(100)]))
    const revision = store.usageRevision()
    expect(store.profileStats('UTC').tokens.input).toBe(100)

    // The row keeps its place, so neither the number of reports nor the last of them says it.
    store.mergeProviderHistory(THREAD, '2', entriesOf([turn(250)]))
    expect(store.usageEvents().map(({ usage }) => usage.inputTokens)).toEqual([250])
    expect(store.usageRevision()).not.toBe(revision)
    expect(store.profileStats('UTC').tokens.input).toBe(250)
  })

  it('gives a window only what is new while a turn goes on elsewhere', async () => {
    const store = newStore()
    const window = new Window(store)
    const turn: Turn = { id: 'long', at: 1000, steps: [], ended: false }
    turn.steps.push(step('prompt', 'long', 'Do it', 'user'))
    for (let index = 0; index < 20; index += 1) {
      turn.steps.push(step(`step-${index}`, 'long', `output ${index}`))
      if (index % 5 === 0) turn.diff = `change ${index}`
      store.mergeProviderHistory(THREAD, `r${index}`, entriesOf([turn]))
      await window.read()
    }
    turn.ended = true
    store.mergeProviderHistory(THREAD, 'end', entriesOf([turn]))
    await window.read()
    expect(window.resets).toBe(0)
    expect(window.shown?.items).toHaveLength(21)
    expect(window.shown?.ended).toHaveLength(1)
  })

  /** Two thousand steps, which take many slices. */
  const longSession = () =>
    Array.from({ length: 40 }, (_, index): Turn => {
      const id = `turn-${index}`
      return {
        id,
        at: 1000 * (index + 1),
        steps: [
          step(`${id}-prompt`, id, 'Do it', 'user'),
          ...Array.from({ length: 50 }, (_, at) =>
            step(`${id}-step-${at}`, id, `${id} ${at} `.repeat(600)),
          ),
        ],
        ended: true,
      }
    })

  it('brings no turn back that a restore dropped between two slices', async () => {
    const turns = longSession()
    const store = newStore()
    for (const event of eventsOf([
      { id: 'ours', at: 500, steps: [step('ours', 'ours', 'Hello', 'user')], ended: true },
    ]))
      store.append(THREAD, event)
    const checkpoint = store.lastSeq(THREAD)
    const items = async () =>
      (await page(store)).events.flatMap(({ event }) =>
        event.type === 'item.completed' ? [event.item.id] : [],
      )
    /** Merges the session and does `between` after the fifth slice. */
    const merge = (between?: () => void) => {
      let slices = 0
      return store.mergeProviderHistoryInSlices(THREAD, 'one', entriesOf(turns), {
        proceed: () => {
          slices += 1
          if (slices === 5) between?.()
          return true
        },
      })
    }

    let undo = ''
    const stopped = await merge(() => {
      undo = store.saveRestoreUndo(THREAD, checkpoint, 'commit')
    })
    expect(stopped).toEqual({ changed: true, finished: false })
    expect(await items()).toEqual(['ours'])
    // Read again, the session holds nothing that is new since the restore.
    expect(await merge()).toEqual({ changed: false, finished: true })
    expect(await items()).toEqual(['ours'])

    // Undone, the chat gets what the stopped read had left too.
    store.applyRestoreUndo(THREAD, undo)
    expect((await items()).length).toBeGreaterThan(1)
    expect((await merge()).finished).toBe(true)
    expect(await items()).toHaveLength(1 + 40 * 51)

    store.saveRestoreUndo(THREAD, checkpoint, 'commit')
    turns.push({
      id: 'later',
      at: Date.now() + 1000,
      steps: [step('later', 'later', 'And this', 'user')],
      ended: true,
    })
    await merge()
    expect(await items()).toEqual(['ours', 'import:later'])
  })

  it('answers other work while it merges a long session, and stops where it is told to', async () => {
    const entries = entriesOf(longSession())
    const store = newStore()
    let slices = 0
    let proceed = () => slices < 5
    const options = {
      proceed: () => {
        slices += 1
        return proceed()
      },
    }
    const stopped = await store.mergeProviderHistoryInSlices(THREAD, 'one', entries, options)
    expect(stopped).toEqual({ changed: true, finished: false })
    // What is there so far can be read, and a turn may begin on it.
    const partly = await page(store)
    expect(partly.events.length).toBeGreaterThan(1)

    proceed = () => true
    slices = 0
    let others = 0
    let merging = true
    const other = (async () => {
      while (merging) {
        others += 1
        await nextTurn()
      }
    })()
    const merged = await store.mergeProviderHistoryInSlices(THREAD, 'one', entries, options)
    merging = false
    await other
    expect(merged).toEqual({ changed: true, finished: true })
    // How many slices of some milliseconds the rest takes is up to the computer: after each of
    // them the others had their turn.
    expect(slices).toBeGreaterThan(1)
    expect(others).toBeGreaterThanOrEqual(slices)
    const items = (await page(store)).events.flatMap(({ event }): Item[] =>
      event.type === 'item.completed' ? [event.item] : [],
    )
    expect(items).toHaveLength(40 * 51)
  })
})

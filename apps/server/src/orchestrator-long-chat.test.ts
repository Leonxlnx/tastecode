import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DomainEvent, ProviderId } from '@harness/contracts'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import type { AgentSession, ProviderRuntime, StartOptions } from './adapters.js'
import { handoverBudget, handoverPrompt } from './handover.js'
import { WHOLE_LOG } from './history-order.js'
import { compactHistoryReplay } from './history-replay.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { importedEvents } from './provider-history.js'
import { sideChatInstructionsFromReplay } from './side-chat.js'
import { Store } from './store.js'

const root = mkdtempSync(path.join(os.tmpdir(), 'harness-long-chat-'))
const open: Array<{ orchestrator: Orchestrator; store: Store }> = []
afterEach(async () => {
  for (const { orchestrator, store } of open.splice(0)) {
    await orchestrator.disposeAll()
    store.close()
  }
})
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

/** A server on a store, that reads no more than `wholeHistoryBytes` of a chat whole. */
function setup(wholeHistoryBytes?: number) {
  const store = new Store(':memory:')
  store.addProject(root)
  const sent: string[] = []
  const starts: StartOptions[] = []
  const session = (): AgentSession => {
    const listeners: Array<(event: DomainEvent) => void> = []
    return {
      capabilities: {
        steer: false,
        fork: false,
        interrupt: true,
        reasoningItems: false,
        approvals: false,
        images: false,
      },
      sendTurn: async (threadId, text) => {
        sent.push(text)
        const id = `sent-${sent.length}`
        setImmediate(() => {
          for (const listener of listeners)
            listener({
              type: 'turn.started',
              turn: { id, threadId, status: 'running', createdAt: Date.now() },
            })
        })
        return id
      },
      interrupt: async () => {},
      respondToApproval: () => {},
      dispose: () => {},
      on: (event: 'event' | 'log', listener: (value: never) => void) => {
        if (event === 'event') listeners.push(listener as (event: DomainEvent) => void)
      },
    }
  }
  let opened = 0
  const runtimeFor = (provider: ProviderId): ProviderRuntime => ({
    async start(workspacePath, options) {
      starts.push(options)
      opened += 1
      const id = `${provider}-native-${opened}`
      return { thread: { id, provider, workspacePath, createdAt: Date.now() }, session: session() }
    },
    async resume(threadId, workspacePath) {
      const thread = { id: threadId, provider, workspacePath, createdAt: Date.now() }
      return { thread, session: session() }
    },
    async listModels() {
      return []
    },
  })
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    onLog: () => {},
    runtimeFor,
    mcpConfig: new McpConfigStore(path.join(root, 'mcp.json')),
    worktreeRoot: path.join(root, 'trees'),
    ...(wholeHistoryBytes === undefined ? {} : { wholeHistoryBytes }),
  })
  open.push({ orchestrator, store })
  const chat = (id: string, continuedFrom?: string) =>
    store.addThread({
      id,
      projectPath: root,
      provider: 'codex',
      title: id,
      ...(continuedFrom === undefined ? {} : { continuedFrom }),
    })
  return { orchestrator, store, sent, starts, chat }
}

const said = (
  id: string,
  turnId: string,
  role: 'user' | 'assistant',
  text: string,
): DomainEvent => ({
  type: 'item.completed',
  item: { id, turnId, type: 'message', role, status: 'completed', text, createdAt: 1 },
})
const ran = (id: string, turnId: string, text: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId,
    type: 'command',
    status: 'completed',
    command: `run ${id}`,
    text,
    createdAt: 1,
  },
})
/** A turn with a request, steps of a thousand characters each, and an answer. */
function turn(id: string, threadId: string, request: string, steps: number): DomainEvent[] {
  return [
    { type: 'turn.started', turn: { id, threadId, status: 'running', createdAt: 1 } },
    said(`${id}-user`, id, 'user', request),
    ...Array.from({ length: steps }, (_, at) => ran(`${id}-step-${at}`, id, 'x'.repeat(1000))),
    said(`${id}-answer`, id, 'assistant', `Answer of ${id}`),
    { type: 'turn.completed', turnId: id, status: 'completed' },
  ]
}
const append = (store: Store, threadId: string, events: readonly DomainEvent[]) => {
  for (const event of events) store.append(threadId, event)
}
const moved = (store: Store, threadId: string) =>
  store.moveThreadToProvider(threadId, {
    provider: 'claude-code',
    providerSessionId: `${threadId}-moved`,
  })
const send = (orchestrator: Orchestrator, threadId: string, text: string) =>
  orchestrator.submitTurn(threadId, text, [], {}, crypto.randomUUID())
const started = (events: ReadonlyArray<{ event: DomainEvent }>) =>
  events.flatMap(({ event }) => (event.type === 'turn.started' ? [event.turn.id] : []))

describe('a chat too long to read whole', () => {
  it('hands the first request on when it moves, and says what is left out', async () => {
    const { orchestrator, store, sent, chat } = setup(20_000)
    chat('long')
    for (let at = 0; at < 10; at += 1)
      append(store, 'long', turn(`t${at}`, 'long', `Request ${at}: never touch legacy/`, 8))
    moved(store, 'long')

    await send(orchestrator, 'long', 'Go on')

    for (let at = 0; at < 10; at += 1) expect(sent[0]).toContain(`Request ${at}: never touch`)
    expect(sent[0]).toContain('Answer of t9')
    expect(sent[0]).not.toContain('Answer of t0')
    // 10 turns of 8 steps and an answer; the newest 20,000 bytes hold the last 17 of them.
    expect(sent[0]).toMatch(/too long to read whole: about 7\d older answers and steps/)
    expect(sent[0]!.indexOf('Request 0')).toBeLessThan(sent[0]!.indexOf('Request 1'))
  })

  it('hands the request on when the newest turn alone is too long', async () => {
    const { orchestrator, store, sent, chat } = setup(20_000)
    chat('long')
    append(store, 'long', turn('small', 'long', 'The first request', 1))
    append(store, 'long', turn('goal', 'long', 'The long goal', 60))
    moved(store, 'long')

    await send(orchestrator, 'long', 'Go on')

    expect(sent[0]).toContain('The first request')
    expect(sent[0]).toContain('The long goal')
    expect(sent[0]).toContain('Answer of goal')
  })

  it('counts the user messages it has no room for', async () => {
    const { store, chat } = setup()
    chat('long')
    for (let at = 0; at < 5; at += 1)
      append(store, 'long', [said(`u${at}`, `t${at}`, 'user', `${at}`.repeat(1000))])
    const read = store.userMessagesIn('long', WHOLE_LOG, 3_500)
    const texts = read.entries.map(({ event }) =>
      event.type === 'item.completed' ? event.item.text?.[0] : undefined,
    )
    expect(texts).toEqual(['0', '3', '4'])
    expect(read.left).toBe(2)
    expect(store.userMessagesIn('long', WHOLE_LOG, 1).entries).toHaveLength(1)
    expect(store.userMessagesIn('long', [], 3_500)).toEqual({ entries: [], left: 0 })
  })

  it('leaves out what an earlier chat did after the next one took over', async () => {
    const { orchestrator, store, sent, chat } = setup(20_000)
    chat('first')
    append(store, 'first', turn('shared', 'first', 'The shared request', 2))
    chat('second', 'first')
    append(store, 'second', turn('b0', 'second', 'The second chat begins', 2))
    append(store, 'first', turn('branch', 'first', 'Another branch', 2))
    for (let at = 1; at < 6; at += 1)
      append(store, 'second', turn(`b${at}`, 'second', `Second goes on ${at}`, 8))
    const third = await orchestrator.startThread('codex', root, { continueFrom: 'second' })

    await send(orchestrator, third.id, 'Go on')

    expect(sent[0]).toContain('The shared request')
    expect(sent[0]).toContain('The second chat begins')
    expect(sent[0]).not.toContain('Another branch')
  })

  it('keeps what two chats share when the earlier one went on for long after', async () => {
    const { orchestrator, store, sent, chat } = setup(20_000)
    chat('first')
    append(store, 'first', turn('shared', 'first', 'The shared request', 2))
    chat('second', 'first')
    append(store, 'second', turn('b0', 'second', 'The second chat begins', 2))
    for (let at = 0; at < 6; at += 1)
      append(store, 'first', turn(`a${at}`, 'first', `Another branch ${at}`, 8))
    moved(store, 'second')
    const third = await orchestrator.startThread('codex', root, { continueFrom: 'second' })

    await send(orchestrator, 'second', 'Go on there')
    await send(orchestrator, third.id, 'Go on here')

    for (const prompt of sent) {
      expect(prompt).toContain('The shared request')
      expect(prompt).toContain('Answer of shared')
      expect(prompt).not.toContain('Another branch')
    }
    expect(sent).toHaveLength(2)
  })

  it('opens a side chat although the newest turn alone is too long', async () => {
    const { orchestrator, store, starts, chat } = setup(20_000)
    chat('long')
    append(store, 'long', turn('small', 'long', 'The first request', 1))
    append(store, 'long', turn('goal', 'long', 'The long goal', 60).slice(0, -2))

    await orchestrator.startSideThread('long')

    expect(JSON.stringify(starts[0])).toContain('The long goal')
  })

  it('answers with the start and the request of a turn it begins inside of', async () => {
    const { orchestrator, store, chat } = setup(20_000)
    chat('long')
    append(store, 'long', turn('small', 'long', 'The first request', 1))
    append(store, 'long', turn('goal', 'long', 'The long goal', 60))

    const events = await orchestrator.history('long')

    expect(started(events)).toEqual(['goal'])
    expect(events[1]?.event).toEqual(said('goal-user', 'goal', 'user', 'The long goal'))
    expect(events.at(-1)?.seq).toBe(store.lastSeq('long'))
    expect(events.length).toBeLessThan(25)
    // Where whole turns fit, it begins with one of them and nothing in front of it.
    for (let at = 0; at < 4; at += 1)
      append(store, 'long', turn(`t${at}`, 'long', `Request ${at}`, 8))
    const whole = await orchestrator.history('long')
    expect(started(whole)).toEqual(['t2', 't3'])
    expect(whole[0]?.event.type).toBe('turn.started')
  })

  describe('whose saved session was read after newer turns', () => {
    /** Six turns of yesterday, read in behind the chat's own turn of today. */
    async function late(limit?: number) {
      const chat = setup(limit)
      const { store } = chat
      chat.chat('long')
      const now = Date.now()
      const at = (events: DomainEvent[], createdAt: number) =>
        events.map((event): DomainEvent => {
          if (event.type === 'turn.started') return { ...event, turn: { ...event.turn, createdAt } }
          if (event.type === 'item.completed')
            return { ...event, item: { ...event.item, createdAt } }
          return event
        })
      append(store, 'long', at(turn('own', 'long', 'Request of today', 1), now))
      const entries = Array.from({ length: 6 }, (_, count) =>
        at(
          turn(`import:t${count}`, 'long', `Request ${count} of yesterday`, 8),
          now - 86_400_000 + count * 1000,
        ).map((event, index) => ({ key: `${count}:${index}`, event })),
      ).flat()
      const session = { id: 'long', workspacePath: root, createdAt: 1, updatedAt: 1, revision: '1' }
      store.linkProviderHistory('codex', 'long', { ...session, title: 'long' })
      await store.mergeProviderHistoryInSlices('long', '1', entries, { proceed: () => true })
      return chat
    }

    it('hands on its latest answers, not what was read last', async () => {
      const { orchestrator, store, sent } = await late(20_000)
      moved(store, 'long')

      await send(orchestrator, 'long', 'Go on')

      const places = [
        'Request 0 of yesterday',
        'Request 5 of yesterday',
        'Answer of import:t5',
        'Request of today',
        'Answer of own',
      ].map((text) => sent[0]!.indexOf(text))
      expect(places.every((place) => place > 0)).toBe(true)
      expect(places).toEqual(places.toSorted((a, b) => a - b))
      expect(sent[0]).not.toContain('Answer of import:t0')
      // 6 turns of 8 steps and an answer, and one of a step and an answer.
      expect(sent[0]).toMatch(/too long to read whole: about 3\d older answers and steps/)
    })

    it('answers with its latest turns, and says that it goes to the end', async () => {
      const { orchestrator, store } = await late(20_000)
      const events = await orchestrator.history('long')
      expect(started(events)).toEqual(['import:t5', 'own'])
      expect(events.at(-1)?.seq).toBe(store.lastSeq('long'))
      const inside = await (await late(5_000)).orchestrator.history('long')
      expect(started(inside)).toEqual(['own'])
    })

    it('begins inside a turn as in any other chat', async () => {
      const { store } = await late()
      const part = await store.newestPart('long', 5_000, store.lastSeq('long') + 1, {
        anywhere: true,
      })
      const rows = await store.historyInSlices('long', [...part.older, ...part.newest])
      const shown = compactHistoryReplay(store.history('long')).map(({ event }) => event)
      expect(rows.map(({ event }) => event)).toEqual(shown)
      const opening = await store.historyOpening('long', part)
      expect(opening.map(({ event }) => event.type)).toEqual(['turn.started', 'item.completed'])
      expect(started(opening)).toEqual(['import:t5'])
    })
  })

  it('counts a saved replay, and reads none that is too long', async () => {
    const { orchestrator, store, chat } = setup(20_000)
    chat('long')
    append(store, 'long', turn('t0', 'long', 'Request 0', 8))
    const all = () => store.history('long')
    // Short enough: the replay is kept, and the next read goes on from it.
    expect(await orchestrator.history('long')).toEqual(compactHistoryReplay(all()))
    expect(store.replaySnapshotBase('long')?.seq).toBe(store.lastSeq('long'))
    append(store, 'long', turn('t1', 'long', 'Request 1', 4))
    expect(started(await orchestrator.history('long'))).toEqual(['t0', 't1'])
    // What is newer than the replay would fit by itself, but not with it.
    append(store, 'long', turn('t2', 'long', 'Request 2', 8))
    expect(started(await orchestrator.history('long'))).toEqual(['t1', 't2'])

    // One an earlier build saved, at the chat's end.
    store.saveReplaySnapshot('long', store.lastSeq('long'), compactHistoryReplay(all()))
    expect(store.tailReplaySnapshotForResponse('long')).toBeDefined()
    expect(started(await orchestrator.history('long'))).toEqual(['t1', 't2'])
    // And one some rows behind it.
    append(store, 'long', turn('t3', 'long', 'Request 3', 1))
    expect(started(await orchestrator.history('long'))).toEqual(['t1', 't2', 't3'])
  })

  it('has what was written while it was read', async () => {
    const { store, chat } = setup()
    chat('long')
    for (let at = 0; at < 300; at += 1)
      append(store, 'long', turn(`t${at}`, 'long', `Request ${at}`, 8))
    const reading = store.historyInSlices('long', WHOLE_LOG)
    await new Promise((resolve) => setImmediate(resolve))
    // Going back takes rows out under the read, which then has to begin again.
    const kept = store.lastSeq('long') - 11
    store.saveRestoreUndo('long', kept, 'a'.repeat(40))
    expect(await reading).toEqual(store.history('long'))
    expect(store.lastSeq('long')).toBe(kept)
  })
})

/** Numbers that are the same in every run. */
function random(seed: number) {
  let state = seed
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
    return Math.floor((state / 2 ** 32) * below)
  }
}

describe('a chat short enough to read whole', () => {
  it('hands on what it always did, whatever its rows are', async () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const next = random(seed)
      const { orchestrator, store, sent, starts, chat } = setup()
      chat('one')
      let count = 0
      const some = (id: string): DomainEvent[] => {
        const events = turn(id, 'one', `Request ${id}`, next(4))
        if (next(3) === 0)
          events.splice(next(events.length), 0, {
            type: 'thread.error',
            threadId: 'one',
            message: `e${next(3)}`,
          })
        if (next(4) === 0) events.pop()
        // A row that names no turn, one still open, and text that streams.
        if (next(3) === 0) events.push(said(`${id}-loose`, '', 'assistant', 'No turn'))
        if (next(3) === 0)
          events.push(
            {
              ...(ran(`${id}-open`, id, '') as Extract<DomainEvent, { type: 'item.completed' }>),
              type: 'item.started',
            },
            { type: 'item.delta', turnId: id, itemId: `${id}-open`, textDelta: 'streams' },
          )
        return events
      }
      for (let at = 0; at < 3 + next(4); at += 1) {
        if (next(3) === 0) {
          // Read from a saved session, and read again with less in it, which hides rows.
          const imported = Array.from({ length: 2 + next(2) }, (_, turnAt) =>
            turn(`s${turnAt}`, 'one', `Saved ${turnAt}`, 1 + next(2)),
          ).flat()
          store.mergeProviderHistory('one', `r${at}`, importedEvents(imported, 'one', []))
        } else append(store, 'one', some(`t${(count += 1)}`))
        if (next(3) === 0) await orchestrator.history('one')
        if (next(5) === 0)
          store.saveRestoreUndo('one', store.lastSeq('one') - next(6), 'b'.repeat(40))
      }
      append(store, 'one', turn('last', 'one', 'The last request', 1))
      const through = store.lastSeq('one')
      const own = compactHistoryReplay(store.history('one'))
      const request = 'Go on'
      const shown = await orchestrator.history('one')
      expect(shown.map(({ event }) => event)).toEqual(own.map(({ event }) => event))
      await orchestrator.startSideThread('one')
      expect(JSON.stringify(starts.at(-1))).toContain(
        JSON.stringify(sideChatInstructionsFromReplay(own)).slice(1, -1),
      )
      moved(store, 'one')
      await send(orchestrator, 'one', request)
      expect(store.lastSeq('one')).toBeGreaterThan(through)
      const expected = handoverPrompt({
        conversations: [own],
        request,
        budget: handoverBudget({ request }),
        keepAttachment: () => false,
      })
      // Only what git says of the folder is not from the chat.
      expect(sent[0]!.replace(/,\{"kind":"workspace".*?\}(?=\])/, '')).toBe(expected)
    }
  })
})

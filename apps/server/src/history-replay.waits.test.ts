import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { chatRowsOf, rowsOf } from '../../ui/src/chat/rows.js'
import { ChatMirror } from '../../ui/src/engine/chat/mirror.js'
import { compactHistoryReplay, compactOrderedReplay } from './history-replay.js'
import { Store } from './store.js'

type Entry = { seq: number; event: DomainEvent }

const COMPACTING = 'Compacting the conversation'
const DONE = 'Compacted the conversation'

let clock = 0
const item = (id: string, type: Item['type'], text: string, more: Partial<Item> = {}): Item => ({
  id,
  turnId: 'turn-1',
  type,
  status: 'completed',
  text,
  createdAt: ++clock,
  ...more,
})
const over = (one: Item): DomainEvent => ({ type: 'item.completed', item: one })
const began = (one: Item): DomainEvent => ({
  type: 'item.started',
  item: { ...one, status: 'started' },
})
const begin: DomainEvent = {
  type: 'turn.started',
  turn: { id: 'turn-1', threadId: 'thread-1', status: 'running', createdAt: 1 },
}
const finish: DomainEvent = {
  type: 'turn.completed',
  turnId: 'turn-1',
  status: 'completed',
  completedAt: 99,
}
const prompt = over(item('ask', 'message', 'Build it', { role: 'user' }))
const says = (id: string, text: string): DomainEvent[] => {
  const one = item(id, 'message', text, { role: 'assistant' })
  return [
    began({ ...one, text: '' }),
    { type: 'item.delta', turnId: 'turn-1', itemId: id, textDelta: text },
    over(one),
  ]
}
const runs = (id: string): DomainEvent[] => {
  const one = item(id, 'command', 'ok', { command: `npm run ${id}` })
  return [began({ ...one, text: '' }), over(one)]
}
/** A line of what the agent did by itself, as it began and as it went. */
const line = (id: string, text: string, first = COMPACTING): DomainEvent[] => {
  const one = item(id, 'notice', text)
  return [began({ ...one, text: first }), over(one)]
}
const usage: DomainEvent = {
  type: 'usage.updated',
  usage: {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 21_000,
    contextWindow: 200_000,
  },
}

const logged = (events: DomainEvent[]): Entry[] =>
  events.map((event, index) => ({ seq: index + 1, event }))
const window = () =>
  new ChatMirror({
    cwd: '/repo',
    setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
    now: () => 10,
    noticeText: (notice) => `Switched to ${notice.provider}${notice.reason ?? ''}`,
  })

/** What the chat's column draws, folded and opened, as words. */
function drawn(chat: ChatMirror): string[] {
  const words = (row: ReturnType<typeof rowsOf>['rows'][number]) =>
    row.kind === 'steps'
      ? `${row.items.length} steps`
      : row.item.kind === 'notice' || row.item.kind === 'text'
        ? row.item.text
        : row.item.kind
  return chatRowsOf(chat.history().items).rows.flatMap((row) =>
    row.kind === 'work' || row.kind === 'earlier'
      ? [`worked, ${row.steps} steps`, ...row.rows.map((one) => `  ${words(one)}`)]
      : [words(row)],
  )
}

/** The same events as they happen, read back from the saved chat, and after a reconnect. */
function everyWay(events: DomainEvent[]) {
  const live = window()
  for (const [index, event] of events.entries()) live.apply(event, index + 1)

  const dir = mkdtempSync(path.join(tmpdir(), 'history-replay-waits-'))
  const file = path.join(dir, 'events.db')
  try {
    const store = new Store(file)
    store.addProject('/repo')
    store.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'T' })
    for (const event of events) store.append('thread-1', event)
    store.close()
    const reopened = new Store(file)
    const log = reopened.history('thread-1')
    reopened.close()
    // The log keeps what it had: only what is read from it is one line.
    expect(log.map((entry) => entry.event)).toEqual(events)

    const saved = window()
    saved.replay(compactHistoryReplay(log))
    const page = window()
    page.replay(compactOrderedReplay(log))

    // The connection is lost after each event in turn: what was saved until then, then the rest
    // of the log as it stands.
    const reconnected = log.map((_, cut) => {
      const chat = window()
      chat.replay(compactHistoryReplay(log.slice(0, cut + 1)))
      for (const { event, seq } of log.slice(cut + 1)) chat.apply(event, seq)
      return drawn(chat)
    })
    return { live: drawn(live), saved: drawn(saved), page: drawn(page), reconnected }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

function expectSame(events: DomainEvent[], expected: string[]): void {
  const { live, saved, page, reconnected } = everyWay(events)
  expect(live).toEqual(expected)
  expect(saved).toEqual(expected)
  expect(page).toEqual(expected)
  for (const chat of reconnected) expect(chat).toEqual(expected)
}

describe('one line for what an agent did by itself, live, saved and after a reconnect', () => {
  it('is one for a compaction told under two ids, in the place of the first', () => {
    expectSame(
      [
        begin,
        prompt,
        ...runs('a'),
        ...line('c1', DONE),
        usage,
        ...line('c2', `${DONE}: 168k tokens are now 21k`),
        ...says('m', 'Built.'),
        finish,
      ],
      [
        'user',
        'worked, 1 steps',
        '  1 steps',
        `  ${DONE}: 168k tokens are now 21k`,
        'Built.',
        'turn',
      ],
    )
  })

  it('counts several with nothing to see between them, and a try that failed before', () => {
    expectSame(
      [
        begin,
        prompt,
        ...runs('a'),
        ...line('c1', 'The conversation could not be compacted: too many requests'),
        ...line('c2', `${DONE}: 190k tokens are now 150k`),
        ...line('c3', `${DONE}: 150k tokens are now 21k`),
        ...says('m', 'Built.'),
        finish,
      ],
      [
        'user',
        'worked, 1 steps',
        '  1 steps',
        `  ${DONE} 2 times in 3 tries: 190k tokens are now 21k`,
        'Built.',
        'turn',
      ],
    )
  })

  it('leaves each of a long turn where it happened, among its work', () => {
    expectSame(
      [
        begin,
        prompt,
        ...runs('a'),
        ...line('c1', `${DONE}: 168k tokens are now 21k`),
        ...runs('b'),
        ...line('c2', `${DONE}: 170k tokens are now 22k`),
        ...runs('d'),
        ...line('c3', `${DONE}: 171k tokens are now 23k`),
        ...runs('e'),
        ...says('m', 'Built.'),
        finish,
      ],
      [
        'user',
        'worked, 4 steps',
        '  1 steps',
        `  ${DONE}: 168k tokens are now 21k`,
        '  1 steps',
        `  ${DONE}: 170k tokens are now 22k`,
        '  1 steps',
        `  ${DONE}: 171k tokens are now 23k`,
        '  1 steps',
        'Built.',
        'turn',
      ],
    )
  })

  it('does not take a failure for one that worked before it', () => {
    expectSame(
      [
        begin,
        prompt,
        ...line('c1', DONE),
        ...line('c2', 'The conversation could not be compacted.'),
        ...says('m', 'Stuck.'),
        finish,
      ],
      [
        'user',
        'worked, 0 steps',
        `  ${DONE}`,
        'The conversation could not be compacted.',
        'Stuck.',
        'turn',
      ],
    )
  })

  it('stands where it began, also when something came while it lasted', () => {
    const wait = line('c1', DONE)
    expectSame(
      [begin, prompt, ...runs('a'), wait[0]!, ...runs('b'), wait[1]!, ...says('m', 'Ok.'), finish],
      ['user', 'worked, 2 steps', '  1 steps', `  ${DONE}`, '  1 steps', 'Ok.', 'turn'],
    )
  })

  it('keeps a failure in sight that a later one mended', () => {
    const failed = 'The conversation could not be compacted: Too long.'
    expectSame(
      [
        begin,
        prompt,
        ...runs('a'),
        ...line('c1', failed),
        ...runs('b'),
        ...line('c2', DONE),
        ...runs('d'),
        ...says('m', 'Ok.'),
        finish,
      ],
      [
        'user',
        'worked, 3 steps',
        '  1 steps',
        '  1 steps',
        `  ${DONE}`,
        '  1 steps',
        failed,
        'Ok.',
        'turn',
      ],
    )
  })

  it('keeps the order two began in that ran at the same time', () => {
    const answered = 'Codex could not be reached. It answered on try 2.'
    const [c, r] = [line('c1', DONE), line('r1', answered, "Codex can't be reached")]
    const tail = [...line('c2', DONE), ...says('m', 'Ok.'), finish]
    const expected = ['user', 'worked, 0 steps', `  ${DONE}`, `  ${DONE}`, answered, 'Ok.', 'turn']
    expectSame([begin, prompt, c[0]!, r[0]!, c[1]!, r[1]!, ...tail], expected)
    expectSame([begin, prompt, c[0]!, r[0]!, r[1]!, c[1]!, ...tail], expected)
    // Also where nothing is drawn before them, and where the second lasts longer than a third.
    const alone = ['worked, 0 steps', ...expected.slice(2)]
    expectSame([begin, c[0]!, r[0]!, r[1]!, c[1]!, ...tail], alone)
    expectSame([begin, prompt, ...c, r[0]!, ...tail.slice(0, 2), r[1]!, ...tail.slice(2)], expected)
  })

  it('takes one apart again that turns out to have failed, or to have been stopped', () => {
    const failed = 'The conversation could not be compacted: Too long.'
    const again = (text: string, status: 'completed' | 'failed' = 'completed') =>
      over(item('c2', 'notice', text, { status }))
    const events = (end: DomainEvent) => [
      begin,
      prompt,
      ...line('c1', DONE),
      ...line('c2', DONE),
      end,
      ...says('m', 'Ok.'),
      finish,
    ]
    expectSame(events(again(failed)), [
      'user',
      'worked, 0 steps',
      `  ${DONE}`,
      failed,
      'Ok.',
      'turn',
    ])
    expectSame(events(again(COMPACTING, 'failed')), [
      'user',
      'worked, 0 steps',
      `  ${DONE}`,
      'Ok.',
      'turn',
    ])
    // Its sizes come after the answer began.
    expectSame(
      [
        begin,
        prompt,
        ...line('c1', DONE),
        ...line('c2', DONE),
        ...says('m', 'Ok.'),
        again(`${DONE}: 168k tokens are now 21k`),
        finish,
      ],
      ['user', 'worked, 0 steps', `  ${DONE}: 168k tokens are now 21k`, 'Ok.', 'turn'],
    )
  })

  it('is one for two that worked and a try between them that did not', () => {
    const failed = 'The conversation could not be compacted: Too long.'
    const first = line('c1', `${DONE}: 168k tokens are now 90k`)
    const expected = [
      'user',
      'worked, 0 steps',
      `  ${DONE} 2 times in 3 tries: 168k tokens are now 21k`,
      'Ok.',
      'turn',
    ]
    const events = (rest: DomainEvent[]) => [
      begin,
      prompt,
      ...first,
      ...rest,
      ...says('m', 'Ok.'),
      finish,
    ]
    // Each told by an item of its own.
    const third = line('c3', `${DONE}: 90k tokens are now 21k`)
    expectSame(events([...line('c2', failed), ...third]), expected)
    // The try that worked told by the item of the one that did not.
    const mended = over(item('c2', 'notice', `${DONE} on try 2: 90k tokens are now 21k`))
    expectSame(events([...line('c2', failed), began(item('c3', 'notice', '')), mended]), expected)
  })

  it('goes on without the first of several that was taken back', () => {
    const back = over(item('c1', 'notice', COMPACTING, { status: 'failed' }))
    expectSame(
      [
        begin,
        prompt,
        ...line('c1', DONE),
        ...line('c2', `${DONE}: 168k tokens are now 90k`),
        ...line('c3', `${DONE}: 90k tokens are now 21k`),
        back,
        ...says('m', 'Ok.'),
        finish,
      ],
      ['user', 'worked, 0 steps', `  ${DONE} 2 times: 168k tokens are now 21k`, 'Ok.', 'turn'],
    )
  })

  it('is one for a service that was asked again and again', () => {
    const waits = 'Too many requests. Trying again, 1 of 10'
    expectSame(
      [
        begin,
        prompt,
        ...line('r1', 'Too many requests. It answered on try 2.', waits),
        ...line('r2', 'Too many requests. It answered on try 3.', waits),
        ...says('m', 'Ok.'),
        finish,
      ],
      ['user', 'worked, 0 steps', 'Too many requests. It answered on try 3.', 'Ok.', 'turn'],
    )
  })

  it('has no line for one the turn ended in, though it was saved as done', () => {
    const events = [
      begin,
      prompt,
      ...line('c1', COMPACTING),
      ...says('m', 'Ok.'),
      finish,
    ] satisfies DomainEvent[]
    const { saved, page } = everyWay(events)
    const expected = ['user', 'worked, 0 steps', 'Ok.', 'turn']
    expect(saved).toEqual(expected)
    expect(page).toEqual(expected)
  })

  it('says of a chat moved on at once only where it is now', () => {
    const moved = (id: string, provider: 'codex' | 'claude-code' | 'grok', reason?: true) =>
      over(
        item(id, 'notice', '', {
          turnId: '',
          text: undefined,
          notice: { kind: 'provider', provider, ...(reason ? { reason: 'session_missing' } : {}) },
        }),
      )
    expectSame(
      [
        begin,
        prompt,
        ...says('m', 'Ok.'),
        finish,
        moved('n1', 'claude-code'),
        moved('n2', 'grok'),
        moved('n3', 'codex'),
        over(item('ask-2', 'message', 'Go on', { role: 'user', turnId: 'turn-2' })),
        moved('n4', 'grok'),
        // That the session was not there any more is something else.
        moved('n5', 'grok', true),
      ],
      [
        'user',
        'worked, 0 steps',
        'Ok.',
        'turn',
        'Switched to codex',
        'user',
        'Switched to grok',
        'Switched to groksession_missing',
      ],
    )
  })

  it('says the same error once, until something else happened', () => {
    const error = (message: string): DomainEvent => ({
      type: 'thread.error',
      threadId: 'thread-1',
      message,
    })
    const held = 'Could not resume queued prompts: signed out. They remain queued.'
    expectSame(
      [
        begin,
        prompt,
        ...says('m', 'Ok.'),
        finish,
        // Once for every start of the app.
        error(held),
        error(held),
        usage,
        error(held),
        error('Something else'),
        error(held),
      ],
      ['user', 'worked, 0 steps', 'Ok.', 'turn', held, 'Something else', held],
    )
  })

  it('gives a client that draws items as they are one line too, up to the end of the log', () => {
    const log = logged([
      begin,
      prompt,
      ...line('c1', DONE),
      ...line('c2', `${DONE}: 168k tokens are now 21k`),
      finish,
    ])
    const replay = compactHistoryReplay(log)
    const lines = replay.flatMap(({ event }) =>
      event.type === 'item.completed' && event.item.type === 'notice' ? [event.item] : [],
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ id: 'c1', text: `${DONE}: 168k tokens are now 21k` })
    expect(replay.at(-1)?.seq).toBe(log.at(-1)?.seq)
    // A replay that is saved and gone on from says the same.
    expect(compactHistoryReplay(replay)).toEqual(replay)
  })

  it('gives such a client one line for two that worked and a failed try between them', () => {
    const replay = compactHistoryReplay(
      logged([
        begin,
        prompt,
        ...line('c1', `${DONE}: 168k tokens are now 90k`),
        usage,
        ...line('c2', 'The conversation could not be compacted: Too long.'),
        ...line('c3', `${DONE}: 90k tokens are now 21k`),
        ...says('m', 'Ok.'),
        finish,
      ]),
    )
    const lines = replay.flatMap(({ event }) =>
      event.type === 'item.completed' && event.item.type === 'notice'
        ? [[event.item.id, event.item.text]]
        : [],
    )
    expect(lines).toEqual([['c1', `${DONE} 2 times in 3 tries: 168k tokens are now 21k`]])
    expect(replay.filter(({ event }) => event.type === 'usage.updated')).toHaveLength(1)
    expect(compactHistoryReplay(replay)).toEqual(replay)
  })

  it('gives such a client one line for moves and for the same error again, too', () => {
    const moved = (id: string, provider: 'claude-code' | 'grok') =>
      over(item(id, 'notice', '', { turnId: '', notice: { kind: 'provider', provider } }))
    const error: DomainEvent = { type: 'thread.error', threadId: 'thread-1', message: 'Held' }
    const log = logged([
      begin,
      prompt,
      finish,
      moved('n1', 'claude-code'),
      moved('n2', 'grok'),
      error,
      error,
    ])
    const replay = compactHistoryReplay(log)
    expect(replay.slice(3).map(({ event }) => event)).toEqual([
      {
        type: 'item.completed',
        item: expect.objectContaining({ id: 'n1', notice: { kind: 'provider', provider: 'grok' } }),
      },
      error,
    ])
    expect(replay.at(-1)?.seq).toBe(log.at(-1)?.seq)
  })
})

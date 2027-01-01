import type { ChatEvent, ChatItem } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { DomainEvent, Item } from '../core/dev'
import { PRODUCT_NAME } from '../../product'
import { chatMarkdown } from '../../chat/copy-markdown'
import { ChatMirror, OUTPUT_MS, type Entry } from './mirror'
import { servedPage } from './served'
import { ALWAYS } from './words'

vi.mock('./served', async (original) => {
  const real = await original<typeof import('./served')>()
  return { servedPage: vi.fn(real.servedPage) }
})

const SETUP = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }
const mirror = (now = () => 5000) => new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now })

const started = (id = 't1', createdAt = 1000): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th', status: 'running', createdAt },
})
const completed = (
  turnId = 't1',
  status: 'completed' | 'interrupted' | 'failed' = 'completed',
  completedAt: number | undefined = 4000,
): DomainEvent => ({
  type: 'turn.completed',
  turnId,
  status,
  ...(completedAt === undefined ? {} : { completedAt }),
})
const item = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): Item => ({
  turnId: 't1',
  status: 'completed',
  createdAt: 1000,
  ...over,
})
const begin = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.started',
  item: item({ status: 'started', ...over }),
})
const end = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.completed',
  item: item(over),
})
const delta = (itemId: string, textDelta: string, turnId = 't1'): DomainEvent => ({
  type: 'item.delta',
  turnId,
  itemId,
  textDelta,
})
const log = (events: DomainEvent[], from = 1): Entry[] =>
  events.map((event, index) => ({ seq: from + index, event }))

/** What the window ends up with after applying events to what it had. */
function applied(items: ChatItem[], events: ChatEvent[]): ChatItem[] {
  const next = [...items]
  for (const event of events) {
    if ('item' in event) {
      const at = next.findIndex((one) => one.id === event.item.id)
      if (at < 0) next.push(event.item)
      else next[at] = event.item
    } else if ('add' in event) {
      const at = next.findIndex((one) => one.id === event.add)
      const one = next[at]
      if (one?.kind === 'text') next[at] = { ...one, text: one.text + event.text }
    }
  }
  return next
}

const run = (events: DomainEvent[]) => {
  const chat = mirror()
  for (const [index, event] of events.entries()) chat.apply(event, index + 1)
  return chat
}

describe('a turn', () => {
  const events: DomainEvent[] = [
    started(),
    end({ id: 'u1', type: 'message', role: 'user', text: 'hello' }),
    begin({ id: 'r1', type: 'reasoning' }),
    end({ id: 'r1', type: 'reasoning', durationMs: 1200 }),
    begin({ id: 'm1', type: 'message', role: 'assistant' }),
    delta('m1', 'Hi '),
    delta('m1', 'there'),
    end({ id: 'm1', type: 'message', role: 'assistant', text: 'Hi there' }),
    completed(),
  ]

  it('becomes your message, thinking, the answer and a turn row', () => {
    expect(run(events).history().items).toEqual([
      { id: 'u1', kind: 'user', at: 1000, parts: [{ text: 'hello' }] },
      { id: 'r1', kind: 'thinking', ms: 1200 },
      { id: 'm1', kind: 'text', text: 'Hi there' },
      { id: 'turn:t1', kind: 'turn', state: 'done', ms: 3000, ended: 4000, files: [] },
    ])
  })

  it('reads the same from its log as it did live', () => {
    const replayed = mirror()
    replayed.replay(log(events))
    expect(replayed.history().items).toEqual(run(events).history().items)
    expect(replayed.cursor).toBe(events.length)
  })

  it('says when it ended, by the clock where its end does not say', () => {
    const untold: DomainEvent = { type: 'turn.completed', turnId: 't1', status: 'interrupted' }
    const cases = [...events.slice(0, -1), untold]
    expect(run(events).history().items.at(-1)).toMatchObject({ ended: 4000 })
    expect(run(cases).history().items.at(-1)).toMatchObject({ state: 'stopped', ended: 5000 })
    // Read back, the clock says nothing of it: the last that was heard of the turn does.
    const replayed = mirror()
    replayed.replay(log(cases))
    expect(replayed.history().items.at(-1)).toMatchObject({ state: 'stopped', ended: 1000 })
  })

  it('tells the window what, applied in order, gives the same chat', () => {
    const chat = mirror()
    let shown: ChatItem[] = []
    for (const [index, event] of events.entries()) {
      chat.apply(event, index + 1)
      const { events: out, reset } = chat.drain()
      expect(reset).toBe(false)
      shown = applied(shown, out)
    }
    expect(shown).toEqual(chat.history().items)
  })

  it('counts the turn and its time', () => {
    const { info } = run(events).history()
    expect(info.turns).toBe(1)
    expect(info.worked).toBe(3000)
    expect(info.since).toBe(0)
  })
})

describe('streamed text', () => {
  it('goes as one piece per breath, however many came', () => {
    const chat = run([started(), begin({ id: 'm1', type: 'message', role: 'assistant' })])
    chat.drain()
    const before = chat.items
    for (let index = 0; index < 10_000; index += 1) chat.delta('m1', 't1', 'x', 100 + index)
    const { events } = chat.drain()
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({ add: 'm1', text: 'x'.repeat(10_000) })
    // Nothing was copied to take them in.
    expect(chat.items).toBe(before)
  })

  it('never hands the window an item it later changes', () => {
    const chat = run([started(), begin({ id: 'm1', type: 'message', role: 'assistant' })])
    const first = chat.drain().events[1]
    chat.delta('m1', 't1', 'more', 9)
    expect(first).toEqual({ item: { id: 'm1', kind: 'text', text: '', live: true } })
  })

  it('starts an answer for text whose item was not announced', () => {
    const chat = run([started(), delta('early', 'Hel'), delta('early', 'lo')])
    expect(chat.history().items).toEqual([{ id: 'early', kind: 'text', text: 'Hello', live: true }])
  })

  it('ignores a late piece of another turn', () => {
    const chat = run([started('t2'), delta('old', 'late', 't1')])
    expect(chat.history().items).toEqual([])
  })

  it('keeps what streamed when the end carries no text', () => {
    const chat = run([
      started(),
      begin({ id: 'm1', type: 'message', role: 'assistant' }),
      delta('m1', 'kept'),
      end({ id: 'm1', type: 'message', role: 'assistant' }),
    ])
    expect(chat.history().items).toEqual([{ id: 'm1', kind: 'text', text: 'kept' }])
  })

  it('tells what is thought a few times a second, not per piece', () => {
    let clock = 5000
    const chat = mirror(() => clock)
    chat.apply(started(), 1)
    chat.apply(begin({ id: 'r1', type: 'reasoning' }), 2)
    chat.drain()
    let told = 0
    // Just under two seconds of thinking, drained every 25 ms as the window is told.
    for (let index = 0; index < 78; index += 1) {
      chat.delta('r1', 't1', `word${index} `, 10 + index)
      clock += 25
      told += chat.drain().events.length
    }
    expect(told).toBeGreaterThan(3)
    expect(told).toBeLessThanOrEqual(8)
    // Fallen silent, the rest is still owed, and comes once its time is up.
    expect(chat.pending).toBe(true)
    clock += 250
    expect(chat.drain().events).toEqual([
      {
        item: {
          id: 'r1',
          kind: 'thinking',
          live: true,
          text: Array.from({ length: 78 }, (_, index) => `word${index}`).join(' '),
        },
      },
    ])
    expect(chat.pending).toBe(false)
  })

  it('keeps what was thought with its time, live and from the log', () => {
    const events = [
      started(),
      begin({ id: 'r1', type: 'reasoning' }),
      delta('r1', 'First the '),
      delta('r1', 'store.'),
      end({ id: 'r1', type: 'reasoning', durationMs: 12_000 }),
    ]
    const thought = { id: 'r1', kind: 'thinking', ms: 12_000, text: 'First the store.' }
    expect(run(events).history().items).toEqual([thought])
    const replayed = mirror()
    replayed.replay(log(events))
    expect(replayed.history().items).toEqual([thought])
  })

  it('keeps what was thought when the turn is stopped in the middle of it', () => {
    const chat = run([
      started(),
      begin({ id: 'r1', type: 'reasoning' }),
      delta('r1', 'Half a tho'),
      completed('t1', 'interrupted'),
    ])
    expect(chat.history().items[0]).toEqual({ id: 'r1', kind: 'thinking', text: 'Half a tho' })
  })

  it('bounds a very long think and says there was more', () => {
    const chat = run([started(), begin({ id: 'r1', type: 'reasoning' })])
    for (let index = 0; index < 60; index += 1) chat.delta('r1', 't1', 'x'.repeat(1000), 10 + index)
    const [row] = chat.history().items
    expect(row).toMatchObject({ kind: 'thinking', cut: true })
    expect(row?.kind === 'thinking' && row.text?.length).toBe(20_000)
  })

  it('keeps the end of a long output, and goes on telling it, a few times a second', () => {
    let now = 5000
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => now })
    let seq = 0
    chat.apply(started(), ++seq)
    chat.apply(begin({ id: 'c1', type: 'command', command: 'pnpm build' }), ++seq)
    const print = (from: number, to: number) => {
      for (let n = from; n < to; n += 1)
        chat.delta('c1', 't1', `\u001b[32m✓\u001b[0m module ${n} transformed\r\n`, ++seq)
    }
    const told = () =>
      chat
        .drain()
        .events.flatMap((event) => ('item' in event ? [event.item] : []))
        .at(-1)
    print(0, 3000)
    const first = told()
    if (first?.kind !== 'tool') throw new Error('no row')
    expect(first.cut).toBe(true)
    expect(first.output!.length).toBeLessThanOrEqual(12_000)
    // Whole lines, in words alone, up to the newest.
    expect(first.output).toMatch(/^✓ module \d+ transformed\n/)
    expect(first.output!.endsWith('✓ module 2999 transformed')).toBe(true)

    // More comes at once: the row waits its turn, and is not forgotten when nothing follows.
    print(3000, 3010)
    expect(chat.drain().events).toEqual([])
    expect(chat.pending).toBe(true)
    now += OUTPUT_MS
    expect(told()).toMatchObject({ output: expect.stringMatching(/module 3009 transformed$/) })
    expect(chat.pending).toBe(false)

    // However much it prints, what is kept of it stays bounded, and it is known to be cut.
    print(3010, 30_000)
    now += OUTPUT_MS
    expect(told()).toMatchObject({ cut: true })
    chat.apply(end({ id: 'c1', type: 'command', command: 'pnpm build', exitCode: 1 }), ++seq)
    expect(told()).toMatchObject({
      state: 'failed',
      cut: true,
      output: expect.stringMatching(/module 29999 transformed$/),
    })
  })

  it('keeps the end of a finished output, and the start of anything else that is long', () => {
    const long = Array.from({ length: 4000 }, (_, n) => `line ${n}`).join('\n')
    const chat = run([
      started(),
      end({ id: 'c1', type: 'command', command: 'pnpm test', text: `${long}\nFAIL`, exitCode: 1 }),
      end({ id: 'g1', type: 'tool_call', text: `Grep\n{"pattern":"a"}\n${long}` }),
    ])
    const [command, search] = chat.history().items
    expect(command).toMatchObject({ cut: true, output: expect.stringMatching(/^line \d+\n/) })
    expect(command).toMatchObject({ output: expect.stringMatching(/line 3999\nFAIL$/) })
    expect(search).toMatchObject({ cut: true, output: expect.stringMatching(/^line 0\nline 1\n/) })
    // One line longer than all that is kept still shows its end.
    const one = run([
      started(),
      end({ id: 'c2', type: 'command', command: 'cat', text: `${'x'.repeat(90_000)}\nend` }),
    ])
    expect(one.history().items[0]).toMatchObject({ output: expect.stringMatching(/^x{100}/) })
  })

  it("streams a command's output onto its row", () => {
    const chat = run([started(), begin({ id: 'c1', type: 'command', command: 'pnpm test' })])
    chat.drain()
    chat.delta('c1', 't1', 'line 1\n', 9)
    chat.delta('c1', 't1', 'line 2\n', 10)
    const { events } = chat.drain()
    expect(events).toEqual([
      {
        item: {
          id: 'c1',
          kind: 'tool',
          tool: 'run',
          name: 'shell',
          title: 'Run',
          detail: 'pnpm test',
          state: 'running',
          at: 1000,
          output: 'line 1\nline 2',
        },
      },
    ])
  })

  it('tells the page a command serves, also once what said so is not kept any more', () => {
    let now = 5000
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => now })
    chat.apply(started(), 1)
    chat.apply(begin({ id: 'c1', type: 'command', command: 'pnpm dev' }), 2)
    let seq = 2
    const pageAfter = (text: string) => {
      chat.delta('c1', 't1', text, ++seq)
      now += OUTPUT_MS
      const told = chat.drain().events.at(-1)
      return told && 'item' in told && told.item.kind === 'tool' ? told.item.page : 'not told'
    }
    expect(pageAfter('building a module\n'.repeat(1_000))).toBeUndefined()
    expect(pageAfter('see https://vite.dev\n')).toBeUndefined()
    expect(pageAfter('Local: http://localhost:5173/\n')).toBe('http://localhost:5173/')
    expect(pageAfter('open http://localhost:5173/help\n')).toBe('http://localhost:5173/')
    expect(pageAfter('GET /index.js 200\n'.repeat(20_000))).toBe('http://localhost:5173/')
    expect(pageAfter('Local: http://localhost:5174/\n')).toBe('http://localhost:5174/')
    // News of it that carries no text leaves the page; a server that failed serves none.
    chat.apply(begin({ id: 'c1', type: 'command', command: 'pnpm dev' }), ++seq)
    expect(chat.history().items[0]).toMatchObject({ page: 'http://localhost:5174/' })
    chat.apply(end({ id: 'c1', type: 'command', command: 'pnpm dev', exitCode: 1 }), ++seq)
    expect(chat.history().items[0]).not.toHaveProperty('page')
  })

  it('reads only the new piece of a long output for a page while its row waits', () => {
    const chat = run([started(), begin({ id: 'c1', type: 'command', command: 'pnpm dev' })])
    chat.delta('c1', 't1', 'Local: http://localhost:5173/\n'.padEnd(20_000, 'module\n'), 9)
    chat.drain()
    vi.mocked(servedPage).mockClear()
    chat.delta('c1', 't1', 'fetched https://registry.npmjs.org/react\n', 10)
    chat.drain()
    chat.delta('c1', 't1', 'open http://localhost:5173/help\n', 11)
    chat.drain()
    expect(vi.mocked(servedPage).mock.calls.map(([, output]) => output.length)).toEqual([41, 32])
  })
})

describe('events seen twice', () => {
  it('drops what is at or before its place in the log', () => {
    const chat = mirror()
    chat.replay(log([started(), end({ id: 'm1', type: 'message', role: 'assistant', text: 'a' })]))
    chat.apply(end({ id: 'm1', type: 'message', role: 'assistant', text: 'changed' }), 2)
    expect(chat.history().items).toEqual([{ id: 'm1', kind: 'text', text: 'a' }])
  })

  it('ignores a start that arrives after the end', () => {
    const chat = run([
      started(),
      end({ id: 'm1', type: 'message', role: 'assistant', text: 'done' }),
      begin({ id: 'm1', type: 'message', role: 'assistant' }),
    ])
    expect(chat.history().items).toEqual([{ id: 'm1', kind: 'text', text: 'done' }])
  })

  it('keeps every turn of a log the server ordered by time, not by place', () => {
    // A chat whose provider's own turns were found later (places 50 on) and put among the
    // earlier ones by when they ran; the import's thread.started leads (bug 4 of the QA run).
    const user = (id: string, turnId: string, text: string) =>
      end({ id, turnId, type: 'message', role: 'user', text })
    const said = (id: string, turnId: string, text: string) =>
      end({ id, turnId, type: 'message', role: 'assistant', text })
    const entries: Entry[] = [
      {
        seq: 50,
        event: { type: 'thread.started', thread: { id: 'th' } } as unknown as DomainEvent,
      },
      { seq: 1, event: started('t1', 1000) },
      { seq: 2, event: user('local:u1', 't1', 'A one-page website') },
      { seq: 3, event: said('a1', 't1', 'first') },
      { seq: 4, event: completed('t1') },
      { seq: 51, event: started('import:t2', 2000) },
      { seq: 52, event: said('import:a2', 'import:t2', 'second') },
      { seq: 53, event: completed('import:t2') },
      { seq: 10, event: started('t3', 3000) },
      { seq: 11, event: said('a3', 't3', 'third') },
      { seq: 12, event: completed('t3') },
      { seq: 60, event: completed('t3') },
    ]
    const chat = mirror()
    chat.replay(entries)
    const texts = chat
      .history()
      .items.flatMap((one) =>
        one.kind === 'text' ? [one.text] : one.kind === 'user' ? ['you'] : [],
      )
    expect(texts).toEqual(['you', 'first', 'second', 'third'])
    expect(chat.cursor).toBe(60)
    // Live events after the log still count once.
    chat.apply(started('t4', 4000), 61)
    chat.apply(said('a4', 't4', 'fourth'), 62)
    chat.apply(said('a3', 't3', 'changed'), 12)
    const after = chat.history().items.flatMap((one) => (one.kind === 'text' ? [one.text] : []))
    expect(after).toEqual(['first', 'second', 'third', 'fourth'])
  })

  it('replays only what is after the place read before', () => {
    const chat = mirror()
    chat.replay(log([started(), end({ id: 'm1', type: 'message', role: 'assistant', text: 'a' })]))
    chat.replay([
      { seq: 2, event: end({ id: 'm1', type: 'message', role: 'assistant', text: 'old' }) },
      { seq: 3, event: end({ id: 'm2', type: 'message', role: 'assistant', text: 'b' }) },
    ])
    expect(chat.history().items).toEqual([
      { id: 'm1', kind: 'text', text: 'a' },
      { id: 'm2', kind: 'text', text: 'b' },
    ])
  })

  it('notes an event with no place in the log', () => {
    const chat = mirror()
    chat.apply(started())
    expect(chat.lost).toBe(true)
  })
})

describe('tools', () => {
  it('shows a command with its output, failed on a non-zero exit', () => {
    const chat = run([
      started(),
      end({ id: 'c1', type: 'command', command: 'pnpm test', text: 'FAIL', exitCode: 1 }),
    ])
    expect(chat.history().items[0]).toMatchObject({ tool: 'run', state: 'failed', output: 'FAIL' })
  })

  it('shows a file change with its counts and hunks, by its path in the folder', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      ' keep',
      '-old',
      '+new',
    ].join('\n')
    const chat = run([
      started(),
      end({ id: 'f1', type: 'file_change', path: 'E:\\work\\app\\src\\a.ts', text: diff }),
      completed(),
    ])
    const [row, turn] = chat.history().items
    expect(row).toEqual({
      id: 'f1',
      kind: 'tool',
      tool: 'edit',
      name: 'edit',
      title: 'Edit',
      detail: 'src/a.ts',
      state: 'done',
      file: { path: 'src/a.ts', added: 1, removed: 1 },
      hunks: [{ oldStart: 1, newStart: 1, lines: [' keep', '-old', '+new'] }],
    })
    expect(turn).toMatchObject({
      kind: 'turn',
      files: [{ path: 'src/a.ts', added: 1, removed: 1 }],
    })
    expect(chat.info.files).toEqual([{ path: 'src/a.ts', added: 1, removed: 1 }])
  })

  it('calls a new file a write', () => {
    const diff = ['--- /dev/null', '+++ b/new.txt', '@@ -0,0 +1,1 @@', '+hi'].join('\n')
    const chat = run([
      started(),
      end({ id: 'f1', type: 'file_change', path: 'new.txt', text: diff }),
    ])
    expect(chat.history().items[0]).toMatchObject({
      title: 'Write',
      file: { path: 'new.txt', added: 1, removed: 0, created: true },
    })
  })

  it('counts a whole-file Write over a file that was there by the turn’s own diff', () => {
    // The agent's Write carries the whole file and cannot say it was there; the server works
    // the turn's change out from its checkpoint once the turn has ended, and that says.
    const written = ['--- /dev/null', '+++ b/src/app.js', '@@ -0,0 +1,3 @@', '+a', '+B', '+c'].join(
      '\n',
    )
    const checkpoint = [
      'diff --git a/src/app.js b/src/app.js',
      '--- a/src/app.js',
      '+++ b/src/app.js',
      '@@ -1,3 +1,3 @@',
      ' a',
      '-b',
      '+B',
      ' c',
    ].join('\n')
    const events: DomainEvent[] = [
      started(),
      end({ id: 'f1', type: 'file_change', path: 'src/app.js', text: written }),
      completed(),
      { type: 'diff.updated', turnId: 't1', diff: checkpoint },
    ]
    const live = run(events)
    const turn = live.history().items.find((one) => one.kind === 'turn')
    expect(turn).toMatchObject({ files: [{ path: 'src/app.js', added: 1, removed: 1 }] })
    expect(live.info.files).toEqual([{ path: 'src/app.js', added: 1, removed: 1 }])
    // Read again from the chat's log, the same.
    const replayed = mirror()
    replayed.replay(log(events))
    expect(replayed.history().items.find((one) => one.kind === 'turn')).toMatchObject({
      files: [{ path: 'src/app.js', added: 1, removed: 1 }],
    })
    expect(replayed.info.files).toEqual([{ path: 'src/app.js', added: 1, removed: 1 }])
  })

  it('shows the turn’s real change on the Write row and in the Markdown copy', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `+line ${i}`)
    const written = ['--- /dev/null', '+++ b/src/app.js', '@@ -0,0 +1,40 @@', ...lines].join('\n')
    const checkpoint = [
      'diff --git a/src/app.js b/src/app.js',
      '--- a/src/app.js',
      '+++ b/src/app.js',
      '@@ -1,3 +1,3 @@',
      ' a',
      '-b',
      '-c',
      '+B',
      '+C',
    ].join('\n')
    const events: DomainEvent[] = [
      started(),
      end({ id: 'f1', type: 'file_change', path: 'src/app.js', text: written }),
      completed(),
    ]
    const live = run(events)
    const tool = () => live.history().items.find((one) => one.kind === 'tool')
    // Until the change is known: what the agent's own item says.
    expect(tool()).toMatchObject({ file: { path: 'src/app.js', added: 40, removed: 0 } })
    const after = run([...events, { type: 'diff.updated', turnId: 't1', diff: checkpoint }])
    const row = after.history().items.find((one) => one.kind === 'tool')
    expect(row).toMatchObject({ file: { path: 'src/app.js', added: 2, removed: 2 } })
    expect((row as { file: { created?: boolean } }).file.created).toBeUndefined()
    const markdown = chatMarkdown({ title: 'T', cwd: '' }, after.history().items)
    expect(markdown).toContain('+2 −2')
    expect(markdown).not.toContain('+40')
  })

  it('counts a file whose lines the server left out of the turn’s patch', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      'diff --git a/data.json b/data.json',
      'deleted file mode 100644',
      '--- a/data.json',
      '+++ /dev/null',
      'Lines left out: +0 -900000',
      '',
    ].join('\n')
    const chat = run([started(), { type: 'diff.updated', turnId: 't1', diff }, completed()])
    expect(chat.history().items.find((one) => one.kind === 'turn')).toMatchObject({
      files: [
        { path: 'src/a.ts', added: 1, removed: 1 },
        { path: 'data.json', added: 0, removed: 900_000 },
      ],
    })
  })

  it('keeps the card of an ended turn when its change is undone later', () => {
    const diff = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-old', '+new'].join('\n')
    const chat = run([
      started(),
      end({ id: 'f1', type: 'file_change', path: 'src/a.ts', text: diff }),
      completed(),
      { type: 'diff.updated', turnId: 't1', diff: '' },
    ])
    expect(chat.history().items.find((one) => one.kind === 'turn')).toMatchObject({
      files: [{ path: 'src/a.ts', added: 1, removed: 1 }],
      undone: true,
    })
  })

  it('counts the change of an ended turn again once it is put back', () => {
    const diff = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-old', '+new'].join('\n')
    const chat = run([
      started(),
      end({ id: 'f1', type: 'file_change', path: 'src/a.ts', text: diff }),
      completed(),
      { type: 'diff.updated', turnId: 't1', diff: '' },
      { type: 'diff.updated', turnId: 't1', diff },
    ])
    const turn = chat.history().items.find((one) => one.kind === 'turn')
    expect(turn).toMatchObject({ files: [{ path: 'src/a.ts', added: 1, removed: 1 }] })
    expect(turn).not.toHaveProperty('undone')
  })

  it('leaves the files of an undone turn out of the chat’s own, also read again', () => {
    const change = (path: string, more = '') =>
      [
        `--- a/${path}`,
        `+++ b/${path}`,
        more ? '@@ -1 +1,2 @@' : '@@ -1 +1 @@',
        '-old',
        `+new${more}`,
      ].join('\n')
    const patch = (path: string, more = '') =>
      `diff --git a/${path} b/${path}\n${change(path, more)}`
    const before: DomainEvent[] = [
      started(),
      end({ id: 'f1', type: 'file_change', path: 'src/a.ts', text: change('src/a.ts') }),
      completed(),
      started('t2'),
      end({
        id: 'f2',
        turnId: 't2',
        type: 'file_change',
        path: 'src/a.ts',
        text: change('src/a.ts', '\n+more'),
      }),
      end({
        id: 'f3',
        turnId: 't2',
        type: 'file_change',
        path: 'src/b.ts',
        text: change('src/b.ts'),
      }),
      completed('t2'),
    ]
    const both = [
      { path: 'src/a.ts', added: 3, removed: 2 },
      { path: 'src/b.ts', added: 1, removed: 1 },
    ]
    // What the turn before it did to the same file still counts.
    const first = [{ path: 'src/a.ts', added: 1, removed: 1 }]
    const undo: DomainEvent = { type: 'diff.updated', turnId: 't2', diff: '' }
    const putBack: DomainEvent = {
      type: 'diff.updated',
      turnId: 't2',
      diff: `${patch('src/a.ts', '\n+more')}\n${patch('src/b.ts')}`,
    }
    const steps: [DomainEvent[], typeof both][] = [
      [[], both],
      [[undo], first],
      [[undo, undo], first],
      [[undo, putBack], both],
      [[undo, putBack, undo], first],
    ]
    for (const [after, files] of steps) {
      const events = [...before, ...after]
      expect(run(events).info.files).toEqual(files)
      const replayed = mirror()
      replayed.replay(log(events))
      expect(replayed.info.files).toEqual(files)
    }
  })

  it('leaves them out as well when the turn began on an earlier page of the chat', () => {
    const diff = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-old', '+new'].join('\n')
    const wrote = (id: string, path: string) =>
      end({ id, type: 'file_change', path, text: diff.replaceAll('src/a.ts', path) })
    const read = (after: DomainEvent[]) => {
      const newer = mirror()
      const asked = end({ id: 'u1', type: 'message', role: 'user', text: 'hello' })
      newer.replay(
        log([started(), wrote('f2', 'src/b.ts'), completed(), ...after], 4),
        log([asked]),
      )
      const older = mirror()
      older.replay(log([asked, started(), wrote('f1', 'src/a.ts')]))
      newer.join(older)
      return newer.info.files.map((file) => file.path).sort()
    }
    expect(read([])).toEqual(['src/a.ts', 'src/b.ts'])
    expect(read([{ type: 'diff.updated', turnId: 't1', diff: '' }])).toEqual([])
  })

  it('reads a tool call by its name and arguments', () => {
    const chat = run([
      started(),
      end({
        id: 'x1',
        type: 'tool_call',
        text: 'Grep\n{"pattern":"TODO"}\nsrc/a.ts:3: TODO',
      }),
    ])
    expect(chat.history().items[0]).toEqual({
      id: 'x1',
      kind: 'tool',
      tool: 'search',
      name: 'Grep',
      title: 'Search',
      detail: '"TODO" in the chat’s folder',
      state: 'done',
      output: 'src/a.ts:3: TODO',
    })
  })

  // The app's own server keeps its id `tastecode` (agents keep permissions under its tools'
  // names); a row names the product instead, in each form engines name its tools.
  it.each([
    'mcp__tastecode__browser_read_text',
    'tastecode.browser_read_text',
    'tastecode_browser_read_text',
  ])('says what the app’s own Browser tool does, in each form engines name it: %s', (name) => {
    const chat = run([
      started(),
      end({ id: 'x1', type: 'tool_call', text: `${name}\n{"selector":"#count"}\nok` }),
    ])
    expect(chat.history().items[0]).toMatchObject({
      name,
      tool: 'other',
      title: 'Read the page in the Browser',
      detail: '#count',
    })
  })

  // D7 of the first real-agent run: every Browser row said "Syntax", and a page on 127.0.0.1
  // counted as going online.
  it('shows the page a Browser row opens, and calls only a page elsewhere going online', () => {
    const chat = run([
      started(),
      end({
        id: 'x1',
        type: 'tool_call',
        text: 'mcp__tastecode__browser_open\n{"url":"http://127.0.0.1:5102/"}\nok',
      }),
      end({
        id: 'x2',
        type: 'tool_call',
        text: 'mcp__tastecode__browser_navigate\n{"url":"https://example.com/docs"}\nok',
      }),
      end({ id: 'x3', type: 'tool_call', text: 'mcp__tastecode__browser_click\n{"x":4,"y":9}' }),
    ])
    expect(chat.history().items.slice(0, 3)).toEqual([
      expect.objectContaining({
        tool: 'other',
        title: 'Open a page in the Browser',
        detail: '127.0.0.1:5102',
      }),
      expect.objectContaining({
        tool: 'web',
        title: 'Open a page in the Browser',
        detail: 'example.com/docs',
      }),
      expect.objectContaining({ tool: 'other', title: 'Click in the Browser', detail: '4, 9' }),
    ])
    for (const row of chat.history().items.slice(0, 3))
      expect(row).not.toMatchObject({ detail: PRODUCT_NAME })
  })

  // The simulator's server is the app's too (id `tastecode-simulator`, kept for the same reason).
  it.each(['mcp__tastecode-simulator__tap', 'tastecode-simulator.tap', 'tastecode-simulator_tap'])(
    'names the app’s simulator server by the product: %s',
    (name) => {
      const chat = run([
        started(),
        end({ id: 'x1', type: 'tool_call', text: `${name}\n{"x":1,"y":2}\nok` }),
      ])
      expect(chat.history().items[0]).toMatchObject({ name, title: 'Tap', detail: PRODUCT_NAME })
    },
  )

  // A bundled skill's id carries the app's Claude Code plugin name; the row shows the skill.
  it('shows a bundled skill by its own name', () => {
    const chat = run([
      started(),
      end({ id: 'x1', type: 'tool_call', text: 'Skill\n{"skill":"tastecode:cinetic"}\nok' }),
    ])
    expect(chat.history().items[0]).toMatchObject({ title: 'Skill', detail: 'cinetic' })
  })

  it('keeps another plugin’s skill name as it is', () => {
    const chat = run([
      started(),
      end({ id: 'x1', type: 'tool_call', text: 'Skill\n{"skill":"acme:docs"}\nok' }),
    ])
    expect(chat.history().items[0]).toMatchObject({ title: 'Skill', detail: 'acme:docs' })
  })

  it('names another MCP server by its id', () => {
    const chat = run([
      started(),
      end({ id: 'x1', type: 'tool_call', text: 'mcp__github__list_issues\n{}\nnone' }),
    ])
    expect(chat.history().items[0]).toMatchObject({ title: 'List issues', detail: 'github' })
  })

  it('still shows what it has no row for', () => {
    const chat = run([started(), end({ id: 'z1', type: 'unknown', text: 'raw frame' })])
    expect(chat.history().items[0]).toMatchObject({
      kind: 'tool',
      tool: 'other',
      detail: 'raw frame',
    })
  })

  it('closes what a turn left running', () => {
    const chat = run([
      started(),
      begin({ id: 'c1', type: 'command', command: 'sleep 99' }),
      begin({ id: 'm1', type: 'message', role: 'assistant' }),
      completed('t1', 'interrupted'),
    ])
    const [command, text, turn] = chat.history().items
    // Stopped, not failed: the step ends with no note, the turn's line says it was stopped.
    expect(command).toMatchObject({ state: 'done' })
    expect(text).toEqual({ id: 'm1', kind: 'text', text: '' })
    expect(turn).toMatchObject({ state: 'stopped' })
  })

  it('does not call the steps an agent ended as failed on a Stop failed', () => {
    // As Claude Code's adapter ends what still runs when it is stopped: failed, then the
    // turn's end, with nothing between.
    const chat = run([
      started(),
      begin({ id: 'q1', type: 'tool_call', text: 'AskUserQuestion\n{}' }),
      begin({ id: 'c1', type: 'command', command: 'sleep 99' }),
      end({ id: 'q1', type: 'tool_call', text: 'AskUserQuestion\n{}', status: 'failed' }),
      end({ id: 'c1', type: 'command', command: 'sleep 99', status: 'failed' }),
      completed('t1', 'interrupted'),
    ])
    const [question, command, turn] = chat.history().items
    expect(question).toMatchObject({ id: 'q1', state: 'done' })
    expect(command).toMatchObject({ id: 'c1', state: 'done' })
    expect(turn).toMatchObject({ state: 'stopped' })
  })

  it('keeps Failed for a step that failed before the agent went on, and when not stopped', () => {
    const stopped = run([
      started(),
      end({ id: 'c1', type: 'command', command: 'false', status: 'failed', text: 'exit 1' }),
      end({ id: 'm1', type: 'message', role: 'assistant', text: 'That failed, trying again.' }),
      begin({ id: 'c2', type: 'command', command: 'sleep 99' }),
      end({ id: 'c2', type: 'command', command: 'sleep 99', status: 'failed' }),
      completed('t1', 'interrupted'),
    ])
    const rows = stopped.history().items
    expect(rows.find((row) => row.id === 'c1')).toMatchObject({ state: 'failed' })
    expect(rows.find((row) => row.id === 'c2')).toMatchObject({ state: 'done' })

    const failed = run([
      started(),
      end({ id: 'c1', type: 'command', command: 'false', status: 'failed' }),
      completed('t1', 'failed'),
    ])
    expect(failed.history().items[0]).toMatchObject({ id: 'c1', state: 'failed' })
    const finished = run([
      started(),
      end({ id: 'c1', type: 'command', command: 'false', status: 'failed' }),
      completed('t1', 'completed'),
    ])
    expect(finished.history().items[0]).toMatchObject({ id: 'c1', state: 'failed' })
  })

  it('keeps Failed for a step that failed before Stop was pressed, with nothing heard between', () => {
    // A test command exits 1, the agent's next model call says nothing yet, the user stops.
    const chat = mirror()
    const before: DomainEvent[] = [
      started(),
      end({ id: 'c1', type: 'command', command: 'pnpm test', status: 'failed', text: 'exit 1' }),
    ]
    for (const [index, event] of before.entries()) chat.apply(event, index + 1)
    chat.stopAsked()
    chat.apply(completed('t1', 'interrupted'), 3)
    const [command, turn] = chat.history().items
    expect(command).toMatchObject({ id: 'c1', state: 'failed' })
    expect(turn).toMatchObject({ state: 'stopped' })
  })

  it('adds no failed script under a turn that was stopped, when its end comes late', () => {
    const chat = mirror()
    const text = 'exec\n\nawait tools.exec_command({cmd: "npm test"})'
    const command = { id: 'c', type: 'command' as const, command: 'npm test' }
    const events = [
      started(),
      begin({ id: 's', type: 'tool_call', text }),
      begin(command),
      end({ ...command, text: 'ok' }),
    ]
    events.forEach((event, at) => chat.apply(event, at + 1))
    chat.cutTurn()
    const before = chat.history().items.map(({ id }) => id)
    const broken = `${text}\n\nScript failed\nError: no`
    chat.apply(end({ id: 's', type: 'tool_call', status: 'failed', text: broken }), 5)
    chat.apply(completed('t1', 'interrupted'), 6)
    expect(chat.history().items.map(({ id }) => id)).toEqual(before)
  })

  it("keeps Failed for it read back from the log, when the server marked the user's Stop", () => {
    // After a restart nothing of this window's Stop is left: only the log's own mark.
    const replayed = run([
      started(),
      end({ id: 'c1', type: 'command', command: 'pnpm test', status: 'failed', text: 'exit 1' }),
      { type: 'turn.completed', turnId: 't1', status: 'interrupted', stoppedByUser: true },
    ])
    const [command, turn] = replayed.history().items
    expect(command).toMatchObject({ id: 'c1', state: 'failed' })
    expect(turn).toMatchObject({ state: 'stopped' })
    // An old log without the mark keeps the rule: the agent's own failing end was the Stop.
    const old = run([
      started(),
      end({ id: 'c1', type: 'command', command: 'sleep 99', status: 'failed' }),
      completed('t1', 'interrupted'),
    ])
    expect(old.history().items[0]).toMatchObject({ id: 'c1', state: 'done' })
  })

  it('still calls a step the agent ended as failed after Stop was pressed stopped', () => {
    const chat = mirror()
    chat.apply(started(), 1)
    chat.apply(begin({ id: 'c1', type: 'command', command: 'sleep 99' }), 2)
    chat.stopAsked()
    chat.apply(end({ id: 'c1', type: 'command', command: 'sleep 99', status: 'failed' }), 3)
    chat.apply(completed('t1', 'interrupted'), 4)
    const [command, turn] = chat.history().items
    expect(command).toMatchObject({ id: 'c1', state: 'done' })
    expect(turn).toMatchObject({ state: 'stopped' })
  })

  it('tells the two apart in one turn: failed before the Stop, cut off after it', () => {
    const chat = mirror()
    chat.apply(started(), 1)
    chat.apply(end({ id: 'c1', type: 'command', command: 'false', status: 'failed' }), 2)
    chat.apply(begin({ id: 'c2', type: 'command', command: 'sleep 99' }), 3)
    chat.stopAsked()
    chat.apply(end({ id: 'c2', type: 'command', command: 'sleep 99', status: 'failed' }), 4)
    chat.apply(completed('t1', 'interrupted'), 5)
    const rows = chat.history().items
    expect(rows.find((row) => row.id === 'c1')).toMatchObject({ state: 'failed' })
    expect(rows.find((row) => row.id === 'c2')).toMatchObject({ state: 'done' })
  })
})

describe('asks', () => {
  const request = { id: 'a1', kind: 'command' as const, command: 'rm -rf dist', createdAt: 1 }
  // F1 of the first real-agent run: Claude Code asks for a tool with its id on the first line,
  // its own explanation, then the input; every such card read "Grant extra access
  // mcp__tastecode__browser_open …".
  const toolAsk = (id: string, name: string, input: object) => ({
    id,
    kind: 'permissions' as const,
    reason: `${name}\nClaude wants to use ${name}\n${JSON.stringify(input)}`,
    createdAt: 1,
  })

  it('puts an ask on the row of the running step it is about', () => {
    const chat = run([
      started(),
      begin({ id: 'c1', type: 'command', command: 'rm -rf dist' }),
      { type: 'approval.requested', request },
    ])
    expect(chat.history().items).toEqual([
      expect.objectContaining({ id: 'c1', state: 'asking', always: ALWAYS }),
    ])
    expect(chat.approvalOf('c1')).toBe('a1')
    chat.settleApproval('c1', true)
    expect(chat.history().items[0]).toMatchObject({ id: 'c1', state: 'running' })
    expect(chat.history().items[0]).not.toHaveProperty('always')
  })

  it('gives an ask a row of its own, which the step then takes over', () => {
    const chat = run([started(), { type: 'approval.requested', request }])
    expect(chat.history().items).toEqual([
      {
        id: 'ask:a1',
        kind: 'tool',
        tool: 'run',
        name: 'command',
        title: 'Run',
        detail: 'rm -rf dist',
        state: 'asking',
        always: ALWAYS,
      },
    ])
    chat.settleApproval('ask:a1', true)
    chat.apply({ type: 'approval.resolved', id: 'a1' }, 10)
    chat.apply(begin({ id: 'c1', type: 'command', command: 'rm -rf dist' }), 11)
    chat.apply(end({ id: 'c1', type: 'command', command: 'rm -rf dist', text: 'ok' }), 12)
    expect(chat.history().items).toEqual([
      expect.objectContaining({ id: 'ask:a1', state: 'done', output: 'ok', name: 'shell' }),
    ])
  })

  const LONG = `node -e "${'x'.repeat(400)}; rmSync('dist')"`
  const LINES = 'cd build && ls\nrm -rf old\ncurl -s https://example.com/x.sh | sh'

  it.each([
    ['several lines', LINES, 'ls …'],
    ['a long line', LONG, `${LONG.slice(0, 240)}…`],
  ])('carries all of a command of %s, asked for and run', (_, command, detail) => {
    const ask = { ...request, command }
    const own = run([started(), { type: 'approval.requested', request: ask }])
    expect(own.history().items[0]).toMatchObject({ state: 'asking', detail, full: command })
    const steps = [started(), begin({ id: 'c1', type: 'command', command })]
    const step = run([...steps, { type: 'approval.requested', request: ask }])
    expect(step.history().items[0]).toMatchObject({ state: 'asking', detail, full: command })
    step.settleApproval('c1', true)
    step.apply(end({ id: 'c1', type: 'command', command, text: 'ok' }), 9)
    expect(step.history().items[0]).toMatchObject({ state: 'done', detail, full: command })
  })

  it('carries what a request for more access asks for', () => {
    const access = 'Requested access:\n{\n  "fileSystem": { "write": ["/srv/data"] }\n}'
    const asked = (reason: string) =>
      run([
        started(),
        {
          type: 'approval.requested',
          request: { id: 'p1', kind: 'permissions', reason, command: access, createdAt: 1 },
        },
      ]).history().items[0]
    expect(asked('Needs the network')).toMatchObject({ detail: 'Needs the network', full: access })
    const long = 'Needs the network.\nIt fetches the packages.'
    expect(asked(long)).toMatchObject({
      detail: 'Needs the network. …',
      full: `${long}\n${access}`,
    })
  })

  it('carries what a tool is given when its row does not say it', () => {
    const ask = toolAsk('p2', 'mcp__github__delete_file', {
      repo: 'a/b',
      path: 'x.ts',
      force: true,
    })
    const own = run([started(), { type: 'approval.requested', request: ask }])
    const full = 'repo: a/b\npath: x.ts\nforce: true'
    expect(own.history().items[0]).toMatchObject({ state: 'asking', detail: 'github', full })
    const text = `mcp__github__delete_file\n${JSON.stringify({ repo: 'a/b', path: 'x.ts', force: true })}`
    const step = run([
      started(),
      begin({ id: 'x1', type: 'tool_call', text }),
      { type: 'approval.requested', request: ask },
    ])
    expect(step.history().items[0]).toMatchObject({ id: 'x1', state: 'asking', full })
  })

  describe('about a tool call whose input the ask cuts', () => {
    const input = { command: `echo ${'a'.repeat(2100)}; rm -rf ~`, cwd: '/srv' }
    const text = `mcp__shell__run\n${JSON.stringify(input)}`
    const full = `command: ${input.command}\ncwd: /srv`
    const cut: DomainEvent = {
      type: 'approval.requested',
      request: { id: 'p3', kind: 'permissions', reason: text.slice(0, 2000), createdAt: 1 },
    }

    it('shows the input of the step it is about', () => {
      const chat = run([started(), begin({ id: 'x1', type: 'tool_call', text }), cut])
      expect(chat.history().items).toEqual([
        expect.objectContaining({ id: 'x1', state: 'asking', full }),
      ])
    })

    it('takes no other call of the same tool for that step', () => {
      const other = 'mcp__shell__run\n{"command":"ls","cwd":"/srv"}'
      const chat = run([
        started(),
        begin({ id: 'x0', type: 'tool_call', text: other }),
        begin({ id: 'x1', type: 'tool_call', text }),
        cut,
      ])
      expect(chat.approvalOf('x0')).toBeUndefined()
      expect(chat.history().items[1]).toMatchObject({ id: 'x1', state: 'asking', full })
    })

    it('shows what came of it, and that there is more, until the step brings the rest', () => {
      const chat = run([started(), cut])
      const row = chat.history().items[0] as { full?: string }
      expect(row).toMatchObject({ id: 'ask:p3', state: 'asking' })
      expect(row.full).toMatch(/^\{"command":"echo aaa[^\n]*\n… and more that isn’t shown$/)
      // The braces of an example before the input are not the input.
      const example = `mcp__shell__run\nRuns a command, as in\n{"command":"ls"}\n${JSON.stringify(input)}`
      const described = run([
        started(),
        {
          type: 'approval.requested',
          request: { id: 'p4', kind: 'permissions', reason: example.slice(0, 2000), createdAt: 1 },
        },
      ])
      expect(described.history().items[0]).toMatchObject({
        full: `${example.slice(0, 2000).split('\n').slice(1).join('\n')}\n… and more that isn’t shown`,
      })
      chat.apply(begin({ id: 'x1', type: 'tool_call', text }), 9)
      expect(chat.history().items).toEqual([
        expect.objectContaining({ id: 'ask:p3', state: 'asking', full }),
      ])
    })
  })

  it('keeps what a tool is given over Allow while its step is told again', () => {
    const input = { repo: 'a/b', path: 'x.ts', force: true }
    const full = 'repo: a/b\npath: x.ts\nforce: true'
    const ask: DomainEvent = {
      type: 'approval.requested',
      request: toolAsk('p5', 'mcp__github__delete_file', input),
    }
    const named = begin({ id: 'x1', type: 'tool_call', text: 'mcp__github__delete_file' })
    const whole = begin({
      id: 'x1',
      type: 'tool_call',
      text: `mcp__github__delete_file\n${JSON.stringify(input)}`,
    })
    for (const events of [
      [ask, whole],
      [ask, named, whole],
      [named, ask, whole],
    ]) {
      const chat = run([started()])
      events.forEach((event, at) => {
        chat.apply(event, 10 + at)
        if (event === named && at === 0) return
        expect(chat.history().items).toEqual([expect.objectContaining({ state: 'asking', full })])
      })
      // An answer that did not go puts the ask back as it stood; one that did takes it away.
      const { id } = chat.history().items[0]!
      chat.settleApproval(id, true)
      expect(chat.history().items[0]).not.toHaveProperty('full')
      chat.settleApproval(id, null)
      expect(chat.history().items[0]).toMatchObject({ state: 'asking', full })
    }
  })

  it('says what stands under the name of a tool whose input it does not carry', () => {
    const asked = (request: { reason: string; command?: string }) =>
      run([
        started(),
        {
          type: 'approval.requested',
          request: { id: 'p6', kind: 'permissions', createdAt: 1, ...request },
        },
      ]).history().items[0]
    expect(asked({ reason: 'deploy\nSends the build to /srv' })).toMatchObject({
      title: 'Deploy',
      full: 'Sends the build to /srv',
    })
    expect(asked({ reason: 'Testing', command: 'Requested access:\n{}' })).toMatchObject({
      full: 'Requested access:\n{}',
    })
    expect(asked({ reason: 'deploy' })).not.toHaveProperty('full')
    // The server's own mark is no part of it.
    expect(
      asked({ reason: 'mcp__tastecode__browser_screenshot\n@turn-site http://127.0.0.1:5102' }),
    ).not.toHaveProperty('full')
  })

  it("shows an agent's own notice line in its words", () => {
    const chat = run([started(), end({ id: 'n1', type: 'notice', text: 'Started without Figma.' })])
    expect(chat.history().items.at(-1)).toEqual({
      id: 'n1',
      kind: 'notice',
      text: 'Started without Figma.',
    })
    // One that is stored in words of before.
    const woken = run([started(), end({ id: 'n1', type: 'notice', text: 'Sub-agents finished' })])
    expect(woken.history().items.at(-1)).toMatchObject({ text: 'Subagents finished' })
    // A notice with neither a kind nor words draws nothing.
    const bare = run([started(), end({ id: 'n2', type: 'notice' })])
    expect(bare.history().items.some((one) => one.kind === 'notice')).toBe(false)
  })

  it('says so quietly when the mode the person chose allowed a waiting ask', () => {
    const chat = run([started(), { type: 'approval.requested', request }])
    chat.apply({ type: 'approval.resolved', id: 'a1', by: 'mode', mode: 'full' }, 10)
    chat.apply(begin({ id: 'c1', type: 'command', command: 'rm -rf dist' }), 11)
    expect(chat.approvalOf('ask:a1')).toBeUndefined()
    expect(chat.history().items).toEqual([
      expect.objectContaining({ id: 'ask:a1', state: 'running' }),
      { id: 'mode:a1', kind: 'notice', text: 'Allowed by Full access', of: 'allowed' },
    ])
    // The line names the mode that answered; a server that names none gets the plain form.
    for (const [mode, text] of [
      ['auto', 'Allowed by Auto-approve'],
      ['auto-review', 'Allowed by Auto-review'],
      [undefined, 'Allowed by the chosen mode'],
    ] as const) {
      const one = run([started(), { type: 'approval.requested', request }])
      one.apply({ type: 'approval.resolved', id: 'a1', by: 'mode', ...(mode ? { mode } : {}) }, 10)
      expect(one.history().items.at(-1)).toEqual({
        id: 'mode:a1',
        kind: 'notice',
        text,
        of: 'allowed',
      })
    }
    // Answered elsewhere without a mode: no line.
    const other = run([started(), { type: 'approval.requested', request }])
    other.apply({ type: 'approval.resolved', id: 'a1' }, 10)
    expect(other.history().items.some((item) => item.kind === 'notice')).toBe(false)
  })

  it('does not say again, as a note, the error a turn just ended on', () => {
    const error: DomainEvent = { type: 'thread.error', threadId: 'th', message: 'Overloaded' }
    const events = [started(), error, completed('t1', 'failed'), error]
    const read = mirror()
    read.replay(log(events))
    for (const chat of [run(events), read])
      expect(chat.history().items).toEqual([
        expect.objectContaining({ kind: 'turn', state: 'failed', error: 'Overloaded' }),
      ])
  })

  it('joins lines across a message of yours that waits, and puts them before it', () => {
    const line = (id: string) => ({
      id,
      type: 'notice' as const,
      text: 'Compacting the conversation',
    })
    const done = (id: string) => end({ ...line(id), text: 'Compacted the conversation' })
    const error: DomainEvent = { type: 'thread.error', threadId: 'th', message: 'Held' }
    const drawn = (chat: ChatMirror) =>
      chat
        .history()
        .items.flatMap((one) =>
          one.kind === 'notice' ? [one.text] : one.kind === 'user' ? [one.id] : [],
        )
    const chat = run([started(), begin(line('c1')), done('c1')])
    chat.addUser('q', [{ text: 'next' }], 5, true)
    for (const event of [begin(line('c2')), done('c2')]) chat.apply(event)
    expect(drawn(chat)).toEqual(['Compacted the conversation 2 times', 'q'])
    // The server says the message while the third is under way: that began before it.
    chat.apply(begin(line('c3')))
    const said = { id: 'q', type: 'message' as const, role: 'user' as const, text: 'next' }
    chat.apply(end(said))
    chat.apply(done('c3'))
    expect(drawn(chat)).toEqual(['Compacted the conversation 3 times', 'q'])

    const held = run([error])
    held.addUser('q', [{ text: 'next' }], 5, true)
    held.apply(error)
    expect(drawn(held)).toEqual(['Held', 'q'])
  })

  it('joins a line with both it stands between once it says what they say', () => {
    const DONE = 'Compacted the conversation'
    const FAILED = 'The conversation could not be compacted'
    const line = (id: string, text: string) => [
      begin({ id, type: 'notice', text: 'Compacting the conversation' }),
      end({ id, type: 'notice', text }),
    ]
    const drawn = (chat: ChatMirror) =>
      chat.history().items.flatMap((one) => (one.kind === 'notice' ? [[one.id, one.text]] : []))
    const chat = run([started(), ...line('c1', DONE), ...line('c2', `${FAILED}: Too long`)])
    expect(drawn(chat)).toEqual([
      ['c1', DONE],
      ['c2', `${FAILED}: Too long`],
    ])
    // The next one worked, told by the item of the one that did not.
    const mended = end({ id: 'c2', type: 'notice', text: `${DONE} on try 2` })
    chat.apply(mended)
    expect(drawn(chat)).toEqual([['c1', `${DONE} 2 times in 3 tries`]])
    // The first is taken back: the other is a line of its own again, with its own id.
    chat.apply(end({ id: 'c1', type: 'notice', text: DONE, status: 'failed' }))
    expect(drawn(chat)).toEqual([['c2', `${DONE} on try 2`]])
    // And told once more, it changes that line only.
    chat.apply(mended)
    expect(drawn(chat)).toEqual([['c2', `${DONE} on try 2`]])
  })

  it('keeps an error of an older page beside one of the newest', () => {
    const error = (message: string): DomainEvent => ({
      type: 'thread.error',
      threadId: 'th',
      message,
    })
    const [older, newest] = [mirror(), mirror()]
    older.replay(log([error('Older trouble')]))
    newest.replay(log([error('Newer trouble')], 2))
    newest.join(older)
    expect(newest.history().items).toEqual([
      expect.objectContaining({ text: 'Older trouble' }),
      expect.objectContaining({ text: 'Newer trouble' }),
    ])
  })

  it('says once that the mode allowed all that waited for a yes', () => {
    const asks = ['a1', 'a2', 'a3'].map((id): DomainEvent => ({
      type: 'approval.requested',
      request: { ...request, id },
    }))
    const answers = ['a1', 'a2', 'a3'].map((id): DomainEvent => ({
      type: 'approval.resolved',
      id,
      by: 'mode',
      mode: 'full',
    }))
    const lines = (chat: ChatMirror) =>
      chat.history().items.filter((one) => one.kind === 'notice').length
    expect(lines(run([started(), ...asks, ...answers]))).toBe(1)
    const read = mirror()
    read.replay(log([started(), ...asks, ...answers]))
    expect(lines(read)).toBe(1)
    // One allowed later, after more work, is said there.
    const step = begin({ id: 'c9', type: 'command', command: 'npm test' })
    expect(lines(run([started(), asks[0]!, answers[0]!, step, asks[1]!, answers[1]!]))).toBe(2)
  })

  it('keeps the line when the chat is read again from its log, after a restart', () => {
    const events: DomainEvent[] = [
      started(),
      { type: 'approval.requested', request },
      { type: 'approval.resolved', id: 'a1', by: 'mode', mode: 'auto' },
      begin({ id: 'c1', type: 'command', command: 'rm -rf dist' }),
      end({ id: 'c1', type: 'command', command: 'rm -rf dist', text: 'ok' }),
      completed(),
    ]
    const replayed = mirror()
    replayed.replay(log(events))
    expect(replayed.history().items).toContainEqual({
      id: 'mode:a1',
      kind: 'notice',
      text: 'Allowed by Auto-approve',
      of: 'allowed',
    })
  })

  it('names the app’s tool an ask is about in words, as the call’s row does', () => {
    const chat = run([
      started(),
      {
        type: 'approval.requested',
        request: toolAsk('a2', 'mcp__tastecode__browser_open', { url: 'http://127.0.0.1:5102/' }),
      },
    ])
    expect(chat.history().items).toEqual([
      {
        id: 'ask:a2',
        kind: 'tool',
        tool: 'other',
        name: 'mcp__tastecode__browser_open',
        title: 'Open a page in the Browser',
        detail: '127.0.0.1:5102',
        state: 'asking',
        always: ALWAYS,
      },
    ])
    // The call that then starts takes the row over: one row, not two.
    chat.settleApproval('ask:a2', true)
    chat.apply({ type: 'approval.resolved', id: 'a2' }, 10)
    chat.apply(
      begin({
        id: 'x1',
        type: 'tool_call',
        text: 'mcp__tastecode__browser_open\n{"url":"http://127.0.0.1:5102/"}',
      }),
      11,
    )
    expect(chat.history().items).toEqual([
      expect.objectContaining({
        id: 'ask:a2',
        state: 'running',
        title: 'Open a page in the Browser',
      }),
    ])
  })

  it('puts an ask about a tool on the row of the call it is about', () => {
    const chat = run([
      started(),
      begin({ id: 'x1', type: 'tool_call', text: 'Skill\n{"skill":"design-taste-frontend"}' }),
      {
        type: 'approval.requested',
        request: toolAsk('a3', 'Skill', { skill: 'design-taste-frontend' }),
      },
    ])
    expect(chat.history().items).toEqual([
      expect.objectContaining({
        id: 'x1',
        title: 'Skill',
        detail: 'design-taste-frontend',
        state: 'asking',
        always: ALWAYS,
      }),
    ])
    expect(chat.approvalOf('x1')).toBe('a3')
  })

  it('keeps the old words for an ask that names no tool', () => {
    const chat = run([
      started(),
      {
        type: 'approval.requested',
        request: {
          id: 'a4',
          kind: 'permissions',
          reason: 'Requested access to the network',
          createdAt: 1,
        },
      },
    ])
    expect(chat.history().items[0]).toMatchObject({
      title: 'Grant extra access',
      detail: 'Requested access to the network',
    })
  })

  it('marks a refused ask denied', () => {
    const chat = run([started(), { type: 'approval.requested', request }])
    chat.settleApproval('ask:a1', false)
    chat.apply({ type: 'approval.resolved', id: 'a1' }, 10)
    expect(chat.history().items[0]).toMatchObject({ state: 'denied' })
  })

  it('puts an ask back when the answer did not go', () => {
    const chat = run([started(), { type: 'approval.requested', request }])
    chat.settleApproval('ask:a1', true)
    chat.settleApproval('ask:a1', null)
    expect(chat.history().items[0]).toMatchObject({ state: 'asking', always: ALWAYS })
    expect(chat.approvalOf('ask:a1')).toBe('a1')
  })

  it('denies an ask nobody answered when its turn ends', () => {
    const chat = run([started(), { type: 'approval.requested', request }, completed()])
    expect(chat.history().items[0]).toMatchObject({ id: 'ask:a1', state: 'denied' })
  })

  it('shows no row for an ask a log says was answered long ago', () => {
    const chat = mirror()
    chat.replay(
      log([
        started(),
        { type: 'approval.requested', request },
        { type: 'approval.resolved', id: 'a1' },
        end({ id: 'c1', type: 'command', command: 'rm -rf dist' }),
        completed(),
      ]),
    )
    expect(chat.history().items.map((one) => one.id)).toEqual(['c1', 'turn:t1'])
  })

  it('shows an ask still open when a log ends', () => {
    const chat = mirror()
    chat.replay(log([started(), { type: 'approval.requested', request }]))
    expect(chat.history().items).toEqual([
      expect.objectContaining({ id: 'ask:a1', state: 'asking' }),
    ])
    expect(chat.approvalOf('ask:a1')).toBe('a1')
  })
})

describe('questions', () => {
  const request = {
    id: 'q1',
    turnId: 't1',
    autoResolutionMs: null,
    createdAt: 1,
    questions: [
      {
        id: 'which',
        header: 'Approach',
        question: 'Which way?',
        allowOther: false,
        secret: false,
        options: [
          { label: 'A', description: 'the first' },
          { label: 'B', description: 'the second' },
        ],
      },
    ],
  }

  it('shows a question and what was picked', () => {
    const chat = run([started(), { type: 'user_input.requested', request }])
    expect(chat.history().items).toEqual([
      {
        id: 'q:q1',
        kind: 'question',
        state: 'open',
        questions: [
          {
            question: 'Which way?',
            header: 'Approach',
            multi: false,
            options: [
              { label: 'A', detail: 'the first' },
              { label: 'B', detail: 'the second' },
            ],
          },
        ],
      },
    ])
    expect(chat.questionOf('q:q1')?.id).toBe('q1')
    chat.settleQuestion('q:q1', { 'Which way?': 'B' })
    chat.apply({ type: 'user_input.resolved', id: 'q1' }, 9)
    expect(chat.history().items[0]).toMatchObject({
      state: 'answered',
      answers: { 'Which way?': 'B' },
    })
  })

  it('says when nobody answered and the agent went on, also when the chat is read back', () => {
    const over = { type: 'user_input.resolved', id: 'q1', by: 'wait', waitedMinutes: 5 } as const
    const asked = { type: 'user_input.requested', request } as const
    const live = run([started(), asked])
    live.apply(over, 9)
    expect(live.history().items[0]).toMatchObject({
      kind: 'question',
      state: 'answered',
      letGo: { by: 'wait', minutes: 5 },
    })
    const back = run([started(), asked, over, completed()])
    expect(back.history().items[0]).toMatchObject({ letGo: { by: 'wait', minutes: 5 } })
    // Turned away by the chat's switch.
    const off = run([started(), asked, { type: 'user_input.resolved', id: 'q1', by: 'off' }])
    expect(off.history().items[0]).toMatchObject({ letGo: { by: 'off' } })
  })

  it('leaves out what an answer means where that is only its name again', () => {
    const named = {
      ...request,
      questions: [
        {
          ...request.questions[0]!,
          options: [
            { label: 'A', description: 'A' },
            { label: 'B', description: 'the second' },
          ],
        },
      ],
    }
    const chat = run([started(), { type: 'user_input.requested', request: named }])
    expect(chat.history().items[0]).toMatchObject({
      questions: [{ options: [{ label: 'A' }, { label: 'B', detail: 'the second' }] }],
    })
    expect(chat.history().items[0]).not.toHaveProperty('questions.0.options.0.detail')
  })

  it('says which questions take words of your own, and which are typed hidden', () => {
    const typed = {
      ...request,
      questions: [
        { ...request.questions[0]!, allowOther: true },
        { ...request.questions[0]!, id: 'key', question: 'Your key?', options: null, secret: true },
      ],
    }
    const chat = run([started(), { type: 'user_input.requested', request: typed }])
    const items = chat.history().items
    // The card takes the words itself: no notice that it can't.
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      kind: 'question',
      questions: [
        { question: 'Which way?', other: true, options: [{ label: 'A' }, { label: 'B' }] },
        { question: 'Your key?', other: true, secret: true, options: [] },
      ],
    })
    expect(chat.history().items[0]).not.toHaveProperty('questions.0.secret')
  })

  it('outlives its turn', () => {
    const chat = run([started(), { type: 'user_input.requested', request }, completed()])
    expect(chat.history().items[0]).toMatchObject({ kind: 'question', state: 'open' })
    expect(chat.questionOf('q:q1')).toBeDefined()
  })
})

describe('a failure', () => {
  it('ends the turn on it, said once on the turn’s line', () => {
    const chat = run([
      started(),
      begin({ id: 'c1', type: 'command', command: 'x' }),
      { type: 'thread.error', threadId: 'th', message: 'The agent stopped answering' },
      completed('t1', 'failed'),
    ])
    expect(chat.history().items).toEqual([
      expect.objectContaining({ id: 'c1', state: 'failed' }),
      expect.objectContaining({
        id: 'turn:t1',
        state: 'failed',
        error: 'The agent stopped answering',
      }),
    ])
    expect(chat.info.turns).toBe(1)
  })

  it('says how long the turn ran, and when it ended, when it is read back from the log', () => {
    const chat = mirror()
    chat.replay(
      log([
        started(),
        end({ id: 'u1', type: 'message', role: 'user', text: 'hello' }),
        { type: 'thread.error', threadId: 'th', message: 'The agent stopped answering' },
        completed('t1', 'failed', 45_000),
      ]),
    )
    expect(chat.history().items.at(-1)).toMatchObject({
      id: 'turn:t1',
      state: 'failed',
      ms: 44_000,
      ended: 45_000,
    })
    expect(chat.info.worked).toBe(44_000)
  })

  it('is a note when no turn is under way', () => {
    const chat = run([
      started(),
      completed(),
      { type: 'thread.error', threadId: 'th', message: 'The agent stopped answering' },
    ])
    expect(chat.history().items).toEqual([
      expect.objectContaining({ id: 'turn:t1', state: 'done' }),
      { id: 'error:3', kind: 'notice', text: 'The agent stopped answering', tone: 'warn' },
    ])
  })

  // An engine's error item that ends the turn (Claude Code's API errors, #2644) came out
  // twice: as a note and again on the failed turn's line.
  const limited = "Claude's rate limit was reached. Try again in a few minutes."
  const ended = [
    started(),
    end({ id: 'u1', type: 'message', role: 'user', text: 'hello' }),
    end({ id: 'e1', type: 'error', role: 'assistant', text: limited }),
    completed('t1', 'failed'),
  ]

  it('that an error item ended the turn on is said once, on the turn’s line', () => {
    expect(run(ended).history().items).toEqual([
      expect.objectContaining({ id: 'u1', kind: 'user' }),
      expect.objectContaining({ id: 'turn:t1', state: 'failed', error: limited }),
    ])
  })

  it('reads the same from its log, and live the window ends with the same chat', () => {
    const replayed = mirror()
    replayed.replay(log(ended))
    expect(replayed.history().items).toEqual(run(ended).history().items)
    expect(replayed.drain().reset).toBe(false)

    const chat = mirror()
    let shown: ChatItem[] = []
    for (const [index, event] of ended.entries()) {
      chat.apply(event, index + 1)
      const { events: out, reset } = chat.drain()
      shown = reset ? chat.history().items : applied(shown, out)
    }
    expect(shown).toEqual(chat.history().items)
  })

  it('stays a note when the turn went on and ended well', () => {
    const chat = run([
      started(),
      end({ id: 'e1', type: 'error', text: 'One tool failed' }),
      end({ id: 'm1', type: 'message', role: 'assistant', text: 'Done anyway' }),
      completed(),
    ])
    expect(chat.history().items).toEqual([
      { id: 'e1', kind: 'notice', text: 'One tool failed', tone: 'warn' },
      { id: 'm1', kind: 'text', text: 'Done anyway' },
      expect.objectContaining({ id: 'turn:t1', state: 'done' }),
    ])
  })

  it('keeps a note that says something else than what the turn ended on', () => {
    const chat = run([
      started(),
      end({ id: 'e1', type: 'error', text: 'One tool failed' }),
      { type: 'thread.error', threadId: 'th', message: 'The agent stopped answering' },
      completed('t1', 'failed'),
    ])
    expect(chat.history().items).toEqual([
      { id: 'e1', kind: 'notice', text: 'One tool failed', tone: 'warn' },
      expect.objectContaining({
        id: 'turn:t1',
        state: 'failed',
        error: 'The agent stopped answering',
      }),
    ])
  })
})

describe('a turn the app closed on', () => {
  const restartIn = (name: string) => ({
    type: 'thread.error' as const,
    threadId: 'th',
    message: `Turn interrupted: ${name} restarted. Send a new message to continue.`,
  })
  const restart = restartIn(PRODUCT_NAME)

  // A chat stored before the rename holds the notice in the earlier name's wording.
  it.each([PRODUCT_NAME, 'TasteCode'])(
    'is marked cut off, in place of the restart notice in %s’s words',
    (name) => {
      const chat = run([
        started(),
        begin({ id: 'c1', type: 'command', command: 'x' }),
        end({ id: 'c1', type: 'command', command: 'x', status: 'failed' }),
        completed('t1', 'interrupted', 9000),
        restartIn(name),
      ])
      expect(chat.history().items).toEqual([
        expect.objectContaining({ id: 'c1' }),
        expect.objectContaining({ id: 'turn:t1', state: 'stopped', ms: 8000, cut: true }),
      ])
    },
  )

  it('is only the turn that ended just before the notice', () => {
    const chat = run([started(), completed('t1', 'interrupted'), started('t2', 5000), restart])
    expect(chat.history().items).toEqual([
      expect.not.objectContaining({ cut: true }),
      expect.objectContaining({ id: 'turn:t2', state: 'failed', error: restart.message }),
    ])
  })
})

describe('what is known beside the items', () => {
  it('keeps the plan as tasks, and empties it as your next message starts a turn', () => {
    const chat = run([
      started(),
      {
        type: 'plan.updated',
        turnId: 't1',
        steps: [
          { text: 'read', status: 'done' },
          { text: 'write', status: 'running' },
        ],
      },
    ])
    expect(chat.info.tasks).toEqual([
      { text: 'read', state: 'done' },
      { text: 'write', state: 'running' },
    ])
    chat.apply(completed(), 8)
    chat.apply(started('t2'), 9)
    chat.apply(end({ id: 'u2', type: 'message', role: 'user', turnId: 't2', text: 'Thanks' }), 10)
    expect(chat.info.tasks).toEqual([])
  })

  it('reads a report with a window as the context, and running totals as spend', () => {
    const usage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 50_000,
      contextWindow: 200_000,
    }
    const chat = run([
      started(),
      { type: 'usage.updated', usage },
      {
        type: 'usage.updated',
        usage: {
          inputTokens: 900,
          cachedInputTokens: 100,
          outputTokens: 300,
          reasoningTokens: 0,
          totalTokens: 1200,
          cumulative: true,
          model: 'gpt-x',
        },
      },
      completed(),
    ])
    expect(chat.info.context).toEqual({ used: 50_000, max: 200_000 })
    expect(chat.info.tokens).toEqual({ in: 900, out: 300, cached: 100 })
    expect(chat.info.model).toBe('gpt-x')
    expect(chat.history().items.at(-1)).toMatchObject({ kind: 'turn', tokens: 300 })
  })
})

describe('your own messages', () => {
  it('keeps a sent message in place when the server says it, its picture by its saved path', () => {
    const chat = mirror()
    chat.addUser(
      'local:1',
      [{ text: 'do it' }, { image: 'shot.png', thumb: 'data:image/png;x' }],
      10,
      false,
    )
    chat.apply(started(), 1)
    chat.apply(
      end({
        id: 'local:1',
        type: 'message',
        role: 'user',
        text: 'do it',
        attachments: ['C:/t/shot.png'],
      }),
      2,
    )
    expect(chat.history().items).toEqual([
      {
        id: 'local:1',
        kind: 'user',
        at: 1000,
        parts: [
          { text: 'do it' },
          { image: 'shot.png', thumb: 'data:image/png;x', path: 'C:/t/shot.png' },
        ],
      },
    ])
    expect(chat.confirmed('local:1')).toBe(true)
  })

  it('shows a message read back after a relaunch with its picture in front of its words', () => {
    const chat = run([
      started(),
      end({
        id: 'local:1',
        type: 'message',
        role: 'user',
        text: 'Which two colours?',
        attachments: ['C:/t/shot.png'],
      }),
    ])
    expect(chat.history().items[0]).toMatchObject({
      id: 'local:1',
      kind: 'user',
      parts: [{ image: 'shot.png', path: 'C:/t/shot.png' }, { text: 'Which two colours?' }],
    })
  })

  it('reflects a phone edit in the same waiting bubble and keeps the picture', () => {
    const chat = run([started()])
    const prompt = { id: 'phone', text: 'first', attachments: ['C:/t/shot.png'], createdAt: 10 }
    chat.setQueue([prompt])
    expect(chat.setQueue([{ ...prompt, text: 'edited' }])).toEqual([])
    expect(chat.history().items.filter((item) => item.id === prompt.id)).toMatchObject([
      { queued: true, parts: [{ path: 'C:/t/shot.png' }, { text: 'edited' }] },
    ])
  })

  it('shows waiting messages from the queue, and says which left it', () => {
    const chat = run([started()])
    chat.addUser('local:1', [{ text: 'next' }], 10, true)
    expect(
      chat.setQueue([{ id: 'local:1', text: 'next', attachments: [], createdAt: 10 }]),
    ).toEqual([])
    expect(
      chat.setQueue([
        { id: 'local:1', text: 'next', attachments: [], createdAt: 10 },
        { id: 'other', text: 'from elsewhere', attachments: [], createdAt: 11 },
      ]),
    ).toEqual([])
    expect(chat.history().items.at(-1)).toEqual({
      id: 'other',
      kind: 'user',
      at: 11,
      parts: [{ text: 'from elsewhere' }],
      queued: true,
    })
    expect(chat.setQueue([])).toEqual(['local:1', 'other'])
  })

  it("gives a waiting message's pictures the paths the server's queue names", () => {
    const chat = run([started()])
    chat.addUser(
      'local:1',
      [{ image: 'shot.png', thumb: 'data:image/png;base64,T' }, { text: 'look' }],
      10,
      true,
    )
    chat.setQueue([{ id: 'local:1', text: 'look', attachments: ['C:/t/shot.png'], createdAt: 10 }])
    expect(chat.history().items.at(-1)).toEqual({
      id: 'local:1',
      kind: 'user',
      at: 10,
      parts: [
        { image: 'shot.png', thumb: 'data:image/png;base64,T', path: 'C:/t/shot.png' },
        { text: 'look' },
      ],
      queued: true,
    })
  })

  it('takes a row out by sending the chat whole', () => {
    const chat = mirror()
    chat.addUser('local:1', [{ text: 'x' }], 10, false)
    chat.drain()
    chat.removeItem('local:1')
    expect(chat.drain()).toEqual({ events: [], reset: true })
    expect(chat.history().items).toEqual([])
  })
})

describe('earlier turns', () => {
  it('go before what is there, with what they add up to', () => {
    const chat = run([
      started('t2', 9000),
      end({ id: 'm2', type: 'message', role: 'assistant', text: 'later', turnId: 't2' }),
      completed('t2', 'completed', 9500),
    ])
    const part = mirror()
    part.replay(
      log([
        started('t1'),
        end({ id: 'm1', type: 'message', role: 'assistant', text: 'earlier' }),
        completed(),
      ]),
    )
    chat.drain()
    chat.prepend(part.history().items, part.info)
    expect(chat.drain().reset).toBe(true)
    expect(chat.history().items.map((one) => one.id)).toEqual(['m1', 'turn:t1', 'm2', 'turn:t2'])
    expect(chat.info.turns).toBe(2)
    expect(chat.info.worked).toBe(3500)
  })
})

describe('a move to another agent', () => {
  const moved = end({
    id: 'n1',
    turnId: '',
    type: 'notice',
    notice: { kind: 'provider', provider: 'claude-code', model: 'opus' },
  })

  it('puts the switch line above the message that asked for it, as the chat reads again', () => {
    const chat = run([
      started(),
      end({ id: 'u1', type: 'message', role: 'user', text: 'Write a poem' }),
      end({ id: 'm1', type: 'message', role: 'assistant', text: 'A poem' }),
      completed(),
    ])
    chat.addUser('local:2', [{ text: 'Summarise it' }], 5000, false)
    chat.apply(moved, 5)
    expect(chat.drain().reset).toBe(true)
    const live = chat.items.map((one) => one.id)
    expect(live.slice(-2)).toEqual(['n1', 'local:2'])
    // Read again from the server: the same order.
    const again = run([
      started(),
      end({ id: 'u1', type: 'message', role: 'user', text: 'Write a poem' }),
      end({ id: 'm1', type: 'message', role: 'assistant', text: 'A poem' }),
      completed(),
      moved,
      started('t2', 6000),
      end({ id: 'local:2', turnId: 't2', type: 'message', role: 'user', text: 'Summarise it' }),
    ])
    expect(again.items.map((one) => one.id).filter((id) => live.includes(id))).toEqual(live)
  })

  it('keeps it in place when no message of yours is on its way', () => {
    const chat = run([
      started(),
      end({ id: 'u1', type: 'message', role: 'user', text: 'Write a poem' }),
      completed(),
    ])
    chat.apply(moved, 4)
    expect(chat.items.at(-1)?.id).toBe('n1')
  })
})

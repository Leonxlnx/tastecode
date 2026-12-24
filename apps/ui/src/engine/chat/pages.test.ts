import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '../core/dev'
import { ChatMirror, type Entry } from './mirror'

const SETUP = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }
const mirror = () => new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 9000 })

const at = (seq: number, event: DomainEvent): Entry => ({ seq, event })
const started = (id: string, createdAt = 1000): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th', status: 'running', createdAt },
})
const completed = (turnId: string, completedAt = 4000): DomainEvent => ({
  type: 'turn.completed',
  turnId,
  status: 'completed',
  completedAt,
})
const item = (
  id: string,
  turnId: string,
  over: Partial<Item> = {},
  status: Item['status'] = 'completed',
): DomainEvent => ({
  type: status === 'started' ? 'item.started' : 'item.completed',
  item: { id, turnId, type: 'command', command: 'ls', status, text: id, createdAt: 1, ...over },
})
const prompt = (id: string, turnId: string) =>
  item(id, turnId, { type: 'message', role: 'user', text: 'Do it all' })
const change = (id: string, turnId: string, path: string) =>
  item(id, turnId, {
    type: 'file_change',
    path,
    text: `--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,2 @@\n one\n+two\n`,
  })

/** What the window has once every page of a chat is in, the newest first. */
function opened(...pages: Array<{ events: Entry[]; opening?: Entry[] }>) {
  const chat = mirror()
  chat.replay(pages[0]!.events, pages[0]!.opening)
  const shown = [chat.history().items.map((row) => row.id)]
  for (const { events, opening } of pages.slice(1)) {
    const older = mirror()
    older.replay(events, opening)
    chat.join(older)
    shown.push(chat.history().items.map((row) => row.id))
  }
  return { chat, shown }
}

describe('a turn that is on several pages of a chat', () => {
  const ask = at(2, prompt('ask', 't2'))
  const pages = [
    {
      events: [
        at(1, started('t2')),
        at(8, change('step-5', 't2', 'b.ts')),
        at(9, item('step-6', 't2')),
        at(10, completed('t2')),
      ],
      opening: [ask],
    },
    {
      events: [
        at(1, started('t2')),
        at(5, change('step-3', 't2', 'a.ts')),
        // Nothing says it ended: with the turn it did.
        at(6, item('step-4', 't2', {}, 'started')),
      ],
      opening: [ask],
    },
    {
      events: [
        at(-2, started('t1', 100)),
        at(-1, completed('t1', 300)),
        at(1, started('t2')),
        ask,
        at(3, item('step-1', 't2')),
        at(4, change('step-2', 't2', 'b.ts')),
      ],
    },
  ]

  it('shows its prompt above what is there, and in its place in the end', () => {
    const { shown } = opened(...pages)
    expect(shown).toEqual([
      ['ask', 'step-5', 'step-6', 'turn:t2'],
      ['ask', 'step-3', 'step-4', 'step-5', 'step-6', 'turn:t2'],
      ['turn:t1', 'ask', 'step-1', 'step-2', 'step-3', 'step-4', 'step-5', 'step-6', 'turn:t2'],
    ])
  })

  it('counts the files of all of its pages, and leaves no step of them running', () => {
    const { chat } = opened(...pages)
    const files = [
      { path: 'b.ts', added: 2, removed: 0 },
      { path: 'a.ts', added: 1, removed: 0 },
    ]
    const turn = chat.items.find((row) => row.id === 'turn:t2')
    expect(turn).toMatchObject({ kind: 'turn', ms: 3000 })
    expect(turn?.kind === 'turn' && turn.files).toEqual(expect.arrayContaining(files))
    expect(turn?.kind === 'turn' && turn.files).toHaveLength(2)
    expect(chat.info.files).toHaveLength(2)
    expect(chat.info).toMatchObject({ turns: 2, worked: 3200 })
    expect(chat.items.find((row) => row.id === 'step-4')).toMatchObject({ state: 'failed' })
  })

  it('goes by the change the agent told of the turn where it told one', () => {
    const [newest, ...older] = pages
    const diff: DomainEvent = {
      type: 'diff.updated',
      turnId: 't2',
      diff: '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n+a\n',
      shortened: { diff: 90_000, files: [{ path: 'a.ts', added: 700, removed: 3 }] },
    }
    const events = [...newest!.events]
    events.splice(3, 0, at(9.5, diff))
    const { chat } = opened({ ...newest!, events }, ...older)
    const files = [{ path: 'a.ts', added: 700, removed: 3 }]
    expect(chat.items.find((row) => row.id === 'turn:t2')).toMatchObject({ files })
    expect(chat.info.files).toEqual(files)
    expect(chat.lastDiff).toMatchObject({ turnId: 't2', whole: 90_000 })
  })

  it('goes on with what an older page says still runs', () => {
    const { chat } = opened(
      { events: [at(1, started('t2')), at(9, item('step-6', 't2'))], opening: [ask] },
      pages[1]!,
    )
    expect(chat.items.find((row) => row.id === 'step-4')).toMatchObject({ state: 'running' })
    chat.apply(item('step-4', 't2', { text: 'all of it' }), 11)
    chat.apply(completed('t2'), 12)
    expect(chat.items.map((row) => row.id)).toEqual([
      'ask',
      'step-3',
      'step-4',
      'step-6',
      'turn:t2',
    ])
    expect(chat.items.find((row) => row.id === 'step-4')).toMatchObject({
      state: 'done',
      output: 'all of it',
    })
    expect(chat.items.at(-1)).toMatchObject({ files: [{ path: 'a.ts', added: 1, removed: 0 }] })
  })
})

describe('a turn of a saved chat with no recorded end', () => {
  const said = (id: string, turnId: string, createdAt: number) =>
    item(id, turnId, { type: 'message', role: 'assistant', text: id, createdAt })

  it('ends with its last step where the next one begins, so it folds like the others', () => {
    const { chat } = opened({
      events: [
        at(1, started('import:a')),
        at(2, prompt('ask-a', 'import:a')),
        at(3, said('answer-a', 'import:a', 2500)),
        at(4, item('step-a', 'import:a', { createdAt: 3000 }, 'started')),
        at(5, started('import:b', 90_000)),
        at(6, prompt('ask-b', 'import:b')),
        at(7, said('answer-b', 'import:b', 91_000)),
        at(8, completed('import:b', 92_000)),
      ],
    })
    expect(chat.items.map((row) => row.id)).toEqual([
      'ask-a',
      'answer-a',
      'step-a',
      'turn:import:a',
      'ask-b',
      'answer-b',
      'turn:import:b',
    ])
    expect(chat.items.find((row) => row.id === 'turn:import:a')).toMatchObject({
      state: 'stopped',
      ms: 2000,
      elsewhere: true,
    })
    expect(chat.items.find((row) => row.id === 'step-a')).not.toMatchObject({ state: 'running' })
    expect(chat.items.at(-1)).toMatchObject({ state: 'done', elsewhere: true })
  })

  it('ends at the end of its page when the page after it begins with another turn', () => {
    const { chat } = opened(
      { events: [at(5, started('import:b', 90_000)), at(6, completed('import:b', 92_000))] },
      { events: [at(1, started('import:a')), at(3, said('answer-a', 'import:a', 2500))] },
    )
    expect(chat.items.map((row) => row.id)).toEqual(['answer-a', 'turn:import:a', 'turn:import:b'])
  })

  it('goes on over the pages it is on, and worked until its last step when it is over', () => {
    const { chat } = opened(
      {
        events: [at(1, started('import:a')), at(9, said('last', 'import:a', 7000))],
        opening: [at(2, prompt('ask', 'import:a'))],
      },
      {
        events: [
          at(1, started('import:a')),
          at(2, prompt('ask', 'import:a')),
          at(3, item('first', 'import:a')),
        ],
      },
    )
    expect(chat.items.map((row) => row.id)).toEqual(['ask', 'first', 'last'])
    chat.stopped()
    expect(chat.items.at(-1)).toMatchObject({ id: 'turn:import:a', state: 'stopped', ms: 6000 })
  })

  it('leaves a turn made here open: it may still run', () => {
    const { chat } = opened({
      events: [at(1, started('a')), at(2, item('step', 'a')), at(3, started('b'))],
    })
    expect(chat.items.map((row) => row.id)).toEqual(['step'])
  })
})

describe('a step whose text came shortened', () => {
  const long = item('log', 't1', {
    text: 'first\n… 9 more characters …\nlast',
    shortened: { text: 25 },
  })
  const edit = item('edit', 't1', {
    type: 'file_change',
    path: 'a.ts',
    text: '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n+one\n',
    linesAdded: 3,
    linesRemoved: 0,
    shortened: { text: 5000 },
  })

  it('says so on its row until it is there whole', () => {
    const chat = mirror()
    chat.replay([at(1, started('t1')), at(2, long), at(3, edit), at(4, completed('t1'))])
    expect(chat.items[0]).toMatchObject({ id: 'log', more: true })
    expect(chat.shortened('log')).toEqual([{ row: 'log', item: 'log' }])
    // A turn's line and one of its files: the steps that changed it.
    expect(chat.shortened('turn:t1', 'a.ts')).toEqual([{ row: 'edit', item: 'edit' }])
    expect(chat.shortened('turn:t1', 'b.ts')).toEqual([])

    chat.whole('log', { ...(long as { item: Item }).item, text: 'first\nmiddle\nlast' })
    expect(chat.items[0]).toMatchObject({ output: 'first\nmiddle\nlast', state: 'done' })
    expect(chat.items[0]).not.toHaveProperty('more')
    chat.whole('edit', {
      ...(edit as { item: Item }).item,
      text: '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,3 @@\n+one\n+two\n+three\n',
    })
    expect(chat.items[1]).toMatchObject({
      hunks: [{ lines: ['+one', '+two', '+three'] }],
      file: { path: 'a.ts', added: 3 },
    })
    expect(chat.shortened('turn:t1', 'a.ts')).toEqual([])
    expect(chat.drain().events).toHaveLength(2)
  })

  it('says so of a long command too, which its row shows in full', () => {
    const chat = mirror()
    const command = `node -e "\n${'run()\n'.repeat(1_000)}"`
    const cut = `${command.slice(0, 1_500)}\n… 4,000 more characters …\n"`
    const ran = item('run', 't1', {
      command: cut,
      text: 'done',
      shortened: { command: command.length },
    })
    chat.replay([at(1, started('t1')), at(2, ran), at(3, completed('t1'))])
    expect(chat.items[0]).toMatchObject({ detail: 'node -e " …', full: cut, more: true })

    const { shortened: _shortened, ...whole } = (ran as { item: Item }).item
    chat.whole('run', { ...whole, command })
    expect(chat.items[0]).toMatchObject({ full: command, output: 'done' })
    expect(chat.items[0]).not.toHaveProperty('more')
  })

  it('keeps saying so when its end comes without a text', () => {
    const chat = mirror()
    const running = { ...long, type: 'item.started' as const } as DomainEvent
    if (running.type === 'item.started') running.item = { ...running.item, status: 'started' }
    chat.replay([at(1, started('t1')), at(2, running)])
    // What still runs changes anyway: there is nothing to read yet.
    expect(chat.items[0]).not.toHaveProperty('more')
    const { text: _text, shortened: _shortened, ...rest } = (long as { item: Item }).item
    chat.apply({ type: 'item.completed', item: rest }, 3)
    expect(chat.items[0]).toMatchObject({ more: true, state: 'done' })
  })
})

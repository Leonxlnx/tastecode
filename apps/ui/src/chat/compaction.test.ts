import type { ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { compactionOf, compactionWords, withCompactions, type Compaction } from './compaction'
import { chatMarkdown } from './copy-markdown'
import { marksOf } from './navigator'
import { chatRowsOf, lineAfter, type ChatRowOf } from './rows'

const user = (id: string, text: string, more: object = {}): ChatItem => ({
  id,
  kind: 'user',
  at: 1,
  parts: [{ text }],
  ...more,
})
const text = (id: string, words: string): ChatItem => ({ id, kind: 'text', text: words })
const notice = (id: string, words: string): ChatItem => ({ id, kind: 'notice', text: words })
const tool = (id: string): ChatItem => ({
  id,
  kind: 'tool',
  tool: 'read',
  name: 'Read',
  title: 'Read',
  state: 'done',
})
const end = (id: string, more: Partial<Extract<ChatItem, { kind: 'turn' }>> = {}): ChatItem => ({
  id,
  kind: 'turn',
  state: 'done',
  ms: 44_000,
  files: [],
  ...more,
})

const seconds = (ms: number) => `${ms / 1000}s`
/** What the chat shows: a compaction's words, or the id of anything else. */
const shown = (list: ChatItem[], working = false) =>
  withCompactions(list, working).map((item) =>
    item.kind === 'compact' ? compactionWords(item, seconds) : item.id,
  )

describe('a /compact as one line', () => {
  // As the providers and the importers record them.
  it.each<[string, ChatItem[], string]>([
    ['Claude Code’s own history', [text('x', 'Compacted'), end('t')], 'Context compacted in 44s'],
    ['a history with nothing but its end', [end('t')], 'Context compacted in 44s'],
    [
      'a chat from here, with what came of it',
      [
        notice('n', 'Compacted the conversation: 168k tokens are now 21k'),
        text('x', 'Compacted '),
        end('t'),
      ],
      'Context compacted in 44s · 168k tokens are now 21k',
    ],
    ['Codex', [notice('n', 'Compacted the conversation'), end('t')], 'Context compacted in 44s'],
    [
      'one read from an app that saved no times',
      [end('t', { ms: 0, elsewhere: true })],
      'Context compacted',
    ],
    [
      'one that ended as it was done',
      [text('x', 'Compacted'), end('t', { state: 'stopped' })],
      'Context compacted in 44s',
    ],
    ['a stopped one', [end('t', { state: 'stopped', ms: 5000 })], 'Compacting stopped after 5s'],
    [
      'one with nothing to do',
      [text('x', 'Error: No messages to compact'), end('t')],
      'Context could not be compacted: No messages to compact',
    ],
    [
      'one its adapter says did not work',
      [
        notice('n', 'The conversation could not be compacted: Not enough messages to compact.'),
        end('t'),
      ],
      'Context could not be compacted: Not enough messages to compact',
    ],
    [
      'one at a limit',
      [
        text(
          'x',
          "Error during compaction: You've hit your session limit · resets 10:10pm (Europe/Warsaw)",
        ),
        end('t'),
      ],
      "Context could not be compacted: You've hit your session limit · resets 10:10pm (Europe/Warsaw)",
    ],
  ])('says it of %s', (_name, after, words) => {
    expect(
      shown([user('u1', 'Go'), text('a1', 'Done'), end('t1'), user('u2', '/compact'), ...after]),
    ) //
      .toEqual(['u1', 'a1', 't1', words])
  })

  it('runs until its turn ends, whatever was heard of it before', () => {
    const sent = [user('u', '/compact')]
    expect(shown(sent, true)).toEqual(['Compacting context'])
    const told = [...sent, notice('n', 'Compacted the conversation')]
    expect(shown(told, true)).toEqual(['Compacting context'])
    // Nothing runs any more, and the end was never heard.
    expect(shown(told)).toEqual(['Context compacted'])
  })

  it('keeps the end of one that failed or was cut off, for what that offers', () => {
    const failed = end('t', { state: 'failed', error: 'Overloaded' })
    expect(shown([user('u', '/compact'), failed])).toEqual(['Context could not be compacted', 't'])
    const cut = end('t', { state: 'stopped', cut: true, ms: 2000 })
    expect(shown([user('u', '/compact'), cut])).toEqual(['Compacting stopped after 2s', 't'])
  })

  it('leaves the work that went on after it, without a time that is not its own', () => {
    expect(
      shown([
        user('u', '/compact'),
        text('x', 'Compacted'),
        tool('s1'),
        text('a', 'Checked'),
        end('t'),
      ]),
    ).toEqual(['Context compacted', 's1', 'a', 't'])
  })

  it('says it of one the agent did by itself', () => {
    expect(
      shown([
        user('u', 'Go'),
        tool('s1'),
        notice('n', 'Compacted the conversation: 168k tokens are now 21k'),
        tool('s2'),
        end('t'),
      ]),
    ).toEqual(['u', 's1', 'Context compacted · 168k tokens are now 21k', 's2', 't'])
  })

  it('says how many tries one line stands for', () => {
    const line = (text: string) => compactionWords(compactionOf(told(text))!, seconds)
    const told = (text: string) =>
      ({ id: 'n', kind: 'notice', text, of: 'compaction' }) as Extract<ChatItem, { kind: 'notice' }>
    expect(line('Compacted the conversation 2 times in 3 tries: 168k tokens are now 21k')).toBe(
      'Context compacted 2 times in 3 tries · 168k tokens are now 21k',
    )
    expect(line('Compacted the conversation on try 2')).toBe('Context compacted on try 2')
    expect(line('The conversation could not be compacted in 2 tries: Too long.')).toBe(
      'Context could not be compacted in 2 tries: Too long',
    )
    expect(line('The conversation could not be compacted.')).toBe('Context could not be compacted')
    // Its kind is known, so it stays a notice: several can become one line (rows.ts).
    const one = told('Compacted the conversation')
    expect(withCompactions([one])).toEqual([one])
  })

  it('keeps what you asked it to keep', () => {
    const [row] = withCompactions([user('u', '/compact the API\nnotes'), end('t')])
    expect(row).toMatchObject({ kind: 'compact', keep: 'the API\nnotes' })
  })

  it.each<[string, ChatItem[]]>([
    [
      'an agent that answers it in prose',
      [user('u', '/compact'), text('x', 'I have no such'), end('t')],
    ],
    ['an agent that works on it', [user('u', '/compact'), tool('s'), text('x', 'Ok'), end('t')]],
    ['one that was not sent', [user('u', '/compact'), notice('n', 'Not sent')]],
    ['one with another message after it', [user('u', '/compact'), user('v', 'Go'), end('t')]],
    ['one still waiting', [user('u', '/compact', { queued: true }), end('t')]],
    ['another command', [user('u', '/compactor'), end('t')]],
    ['a message about it', [user('u', 'What does /compact do?'), end('t')]],
    ['a long answer that begins so', [text('x', `Compacted ${'the table '.repeat(60)}`)]],
    ['an answer of more lines', [text('x', 'Compacted the table.\n\nIt has 3 rows now.')]],
  ])('leaves %s as it is', (_name, list) => {
    expect(withCompactions(list)).toEqual(list)
  })

  it('hands back the same row while it says the same', () => {
    const list = [user('u', '/compact'), notice('n', 'Compacted the conversation'), end('t')]
    const [row] = withCompactions(list)
    expect(withCompactions([...list, user('v', 'Go')])[0]).toBe(row)
    const auto = [notice('n', 'Compacted the conversation')]
    expect(withCompactions(auto)[0]).toBe(withCompactions(auto)[0])
  })
})

describe('a compaction among the rows', () => {
  const kinds = (rows: ChatRowOf[]) =>
    rows.map((row) => (row.kind === 'item' ? row.item.id : row.kind))

  it('stands between two turns: no work line, no turn end', () => {
    const { rows, starts, said } = chatRowsOf([
      user('u1', 'Go'),
      text('a1', 'Done'),
      end('t1'),
      user('c', '/compact'),
      text('x', 'Compacted'),
      end('t2'),
      user('u2', 'On'),
      tool('s'),
      text('a2', 'Done too'),
      end('t3'),
    ])
    expect(kinds(rows)).toEqual(['u1', 'work', 'a1', 't1', 'c', 'u2', 'work', 'a2', 't3'])
    expect(starts).toEqual([0, 4])
    expect(said.get('t3')).toBe('Done too')
  })

  it('has the work that goes on from it under it', () => {
    const { rows } = chatRowsOf([
      user('c', '/compact'),
      text('x', 'Compacted'),
      tool('s1'),
      text('w', 'One more look'),
      tool('s2'),
      text('a', 'All done'),
      end('t'),
    ])
    expect(kinds(rows)).toEqual(['c', 'work', 'a', 't'])
    const going = chatRowsOf([user('c', '/compact'), text('x', 'Compacted'), tool('s1')], true)
    expect(lineAfter(going.rows, 0)).toBe('c')
  })

  it('is part of the work where the agent did it by itself, in whatever words', () => {
    // A saved chat of another app, in words the server does not use: no kind is known.
    const own = notice('n', 'Context compacted')
    const list = [user('u1', 'Go'), own, tool('s1'), text('w', 'One more look'), tool('s2')]
    const { rows } = chatRowsOf([...list, text('a', 'All done'), end('t')])
    expect(kinds(rows)).toEqual(['u1', 'work', 'a', 't'])
    const [work] = rows.filter((row) => row.kind === 'work')
    expect(kinds(work!.rows)).toEqual(['n', 'steps', 'w', 'steps'])
    // The line of the turn stands under your message, not under the compaction.
    expect(lineAfter(chatRowsOf(list, true).rows, 0)).toBe('u1')
  })

  it('has no second line over one that failed', () => {
    const { rows } = chatRowsOf([user('c', '/compact'), end('t', { state: 'failed' })])
    expect(kinds(rows)).toEqual(['c', 't'])
  })

  it('leaves the line of a turn that has nothing but its end', () => {
    const list = [end('t1', { state: 'stopped' }), end('t2')]
    expect(kinds(chatRowsOf(list).rows)).toEqual(['work', 't1', 'work', 't2'])
  })
})

it('is no message of yours in the index, and a note in the copy of a chat', () => {
  const list = [
    user('u1', 'Go'),
    end('t1'),
    user('c', '/compact'),
    text('x', 'Compacted'),
    end('t2'),
  ]
  expect(marksOf(list, false).map((mark) => mark.id)).toEqual(['u1'])
  const copy = chatMarkdown({ title: 'A chat', cwd: '' }, list)
  expect(copy).toContain('> Note: Context compacted in 44 s')
  expect(copy).not.toContain('/compact')
  const row: Compaction = { id: 'c', kind: 'compact', state: 'running' }
  expect(compactionWords(row, seconds)).toBe('Compacting context')
})

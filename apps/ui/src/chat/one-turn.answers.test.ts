// What of a turn that the agent went on with by itself stays in sight, and what Copy and the files
// card have of it.
import type { ChatFile, ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { asOneTurn, changesOf } from './one-turn'
import { chatRowsOf, foldEarlier, sightOf } from './rows'

type TurnEnd = Extract<ChatItem, { kind: 'turn' }>

const user = (id: string): ChatItem => ({ id, kind: 'user', at: 1, parts: [{ text: id }] })
const text = (id: string, words = `${id}.`): ChatItem => ({ id, kind: 'text', text: words })
const plan = (id: string): ChatItem => ({ id, kind: 'text', text: '1. do it', plan: 'native' })
const ran = (id: string, more: object = {}): ChatItem =>
  ({
    id,
    kind: 'tool',
    tool: 'run',
    name: 'shell',
    title: 'Run',
    detail: id,
    state: 'done',
    ...more,
  }) as ChatItem
const end = (id: string, more: object = {}): ChatItem => ({
  id,
  kind: 'turn',
  state: 'done',
  ms: 1000,
  files: [],
  ...more,
})
const words = (length: number) => 'All of it works. '.repeat(Math.ceil(length / 17)).trim()

const idsOf = (rows: ReturnType<typeof chatRowsOf>['rows']) =>
  rows.map((row) => (row.kind === 'item' ? row.item.id : row.kind))
/** What stands in the chat of an ended turn. */
const seen = (list: ChatItem[]) => idsOf(chatRowsOf(list).rows)
/** The same while it goes on. */
const going = (list: ChatItem[]) => {
  const { rows, starts } = chatRowsOf(list, true)
  return idsOf(foldEarlier(rows, starts.at(-1)!, sightOf(rows, starts.at(-1)!)))
}
const copied = (list: ChatItem[]) => chatRowsOf(list).said.get(list.at(-1)!.id)

describe('an answer that stays in sight', () => {
  it('is every one that says more than all that came after it', () => {
    const report = text('report', words(2000))
    const remark = text('remark', words(130))
    const list = [
      user('ask'),
      ran('1'),
      report,
      end('t1'),
      ran('2'),
      remark,
      end('t2'),
      ran('3'),
      text('last'),
      end('t3'),
    ]
    expect(seen(list.slice(0, 7))).toEqual(['ask', 'work', 'report', 'remark', 't2'])
    expect(seen(list)).toEqual(['ask', 'work', 'report', 'remark', 'last', 't3'])
    expect(copied(list)).toBe([words(2000), words(130), 'last.'].join('\n\n'))
    // One that says as much takes its place.
    list[5] = text('remark', words(1500))
    expect(seen(list)).toEqual(['ask', 'work', 'remark', 'last', 't3'])
  })

  it('is the report after a plan, also with a step after it', () => {
    const list = [user('ask'), ran('1'), plan('plan'), end('t1')]
    list.push(ran('2'), text('report', words(700)), ran('tidy'), end('t2'))
    expect(seen(list)).toEqual(['ask', 'work', 'plan', 'report', 't2'])
    // With nothing said after the plan, that is the answer.
    expect(seen([user('ask'), text('a'), plan('plan'), ran('tidy'), end('t1')])).toEqual([
      'ask',
      'work',
      'plan',
      't1',
    ])
  })

  it('is not a remark from before a report that a step came after', () => {
    const list = [user('ask'), ran('1'), text('remark'), end('t1')]
    list.push(ran('2'), text('report', words(700)), ran('tidy'), end('t2'))
    expect(seen(list)).toEqual(['ask', 'work', 'report', 't2'])
  })

  it('is the report, too, where you sent a message before its turn ended', () => {
    const list = [user('ask'), ran('1'), text('report', words(700)), user('more'), end('t1')]
    list.push(ran('2'), text('note'), end('t2'))
    expect(seen(list)).toEqual(['ask', 'work', 'report', 'more', 'note', 't2'])
  })

  it('is the answer to your message, whatever another message of yours was answered with', () => {
    const list = [user('why'), ran('1'), text('answer'), end('t1')]
    list.push(ran('2'), user('up?'), text('yes'), end('t2'))
    expect(seen(list)).toEqual(['why', 'work', 'answer', 'up?', 'yes', 't2'])
    expect(copied(list)).toBe('answer.\n\nyes.')
  })

  it('is the same as in a chat opened fresh while the agent goes on once more', () => {
    const first = [user('ask'), ran('1'), text('note'), ran('1b'), text('R'), end('t1')]
    const second = [ran('2'), text('B')]
    expect(going([...first, ...second])).toEqual(['ask', 'earlier', 'R', 'B'])
    const list = [...first, ...second, end('t2')]
    expect(seen(list)).toEqual(['ask', 'work', 'B', 't2'])
    const third = [...list, ran('3')]
    expect(going(third)).toEqual(going(structuredClone(third)))
    expect(going(third)).toEqual(['ask', 'earlier', 'B', 'steps'])
  })

  describe('because it asks', () => {
    const over = (question: string) =>
      seen([
        user('ask'),
        ran('1'),
        text('q', question),
        end('t1'),
        ran('2'),
        text('note', 'The tests pass.'),
        end('t2'),
      ]).includes('q')

    it.each([
      ['a mark', 'Which one do you want?'],
      ['a full-width mark', '你想要哪一个？我可以先做第一个。'],
      ['an Arabic mark', 'أي واحد تريد؟'],
      ['a mark and an emoji', 'Which one do you want?🙂'],
      ['choices with letters', 'Which one do you want?\n\nA) fast\n\nB) small'],
      ['bold letters', 'Which one do you want?\n\n**A)** fast\n\n**B)** small'],
      ['a list and a word on it', 'Which one do you want?\n\n- A\n- B\n\nI would take A.'],
      ['text under a choice', 'Which one do you want?\n\n1. Fast\n\n   It needs more memory.'],
      ['a table', 'Which one do you want?\n\n| A | B |\n|---|---|\n| fast | small |'],
      ['code', 'Shall I run this?\n\n```sh\npnpm test\n\npnpm build\n```'],
    ])('with %s', (_, question) => {
      expect(over(question)).toBe(true)
    })

    it.each([
      ['an address', 'It is at http://127.0.0.1/?a=1 now.'],
      ['code', 'This is it now:\n\n```ts\nconst a = b ? c : d\n```'],
      ['a question answered further up', 'Why did it fail?\n\nThe date was wrong.\n\nIt is fixed.'],
    ])('and not with a mark in %s', (_, statement) => {
      expect(over(statement)).toBe(false)
    })

    it('no longer once you said something', () => {
      const list = [user('ask'), ran('1'), text('q', 'Which one?'), end('t1')]
      list.push(ran('2'), text('a', 'Still waiting.'), end('t2'))
      expect(seen(list)).toContain('q')
      list.splice(5, 0, user('the first'), text('ok'))
      // It stands over your message as the answer before it, and what came before that does not.
      expect(seen(list)).toEqual(['ask', 'work', 'q', 'the first', 'ok', 'a', 't2'])
    })
  })
})

describe('Copy', () => {
  it('takes the answer over a card, as it stands there', () => {
    const list = [user('ask'), ran('1'), text('report', words(700)), end('t1')]
    for (const more of [
      { limit: {} },
      { state: 'stopped', cut: true },
      { state: 'stopped' },
    ] as object[]) {
      const all = [...list, ran('2'), text('frag', 'Now the'), end('t2', more)]
      expect(copied(all)).toBe(`${words(700)}\n\nNow the`)
    }
  })

  it('takes a plan and a reply from before, in their order', () => {
    const planned = [user('ask'), ran('1'), plan('plan'), text('q', 'Shall I build it?'), end('t1')]
    planned.push(ran('2'), text('note'), end('t2'))
    expect(seen(planned)).toEqual(['ask', 'work', 'plan', 'q', 'note', 't2'])
    expect(copied(planned)).toBe('1. do it\n\nShall I build it?\n\nnote.')
    const asked = [user('ask'), ran('1'), user('m'), text('reply'), ran('1b'), text('a'), end('t1')]
    asked.push(ran('2'), text('note'), end('t2'))
    expect(seen(asked)).toEqual(['ask', 'work', 'm', 'reply', 'note', 't2'])
    expect(copied(asked)).toBe('reply.\n\nnote.')
  })
})

describe('the changes of a turn', () => {
  const file = (path: string): ChatFile => ({ path, added: 1, removed: 0 })
  const edit = (id: string, path: string, more: object = {}) =>
    ran(id, { tool: 'edit', file: file(path), hunks: [{ id }], ...more })
  const changes = (list: ChatItem[]) => {
    const { rows, patches } = chatRowsOf(list)
    const last = rows.at(-1)
    if (last?.kind !== 'item' || last.item.kind !== 'turn') throw new Error('no end')
    const hunks = [...patches.get(last.item.id)!].map(([path, all]) => [
      path,
      ...all.map((one) => (one as unknown as { id: string }).id),
    ])
    return { end: last.item as TurnEnd, files: last.item.files.map((one) => one.path), hunks }
  }

  it('are not those undone before Continue', () => {
    const { files, hunks } = changes([
      user('ask'),
      edit('one', 'a.ts'),
      end('t1', { state: 'stopped', cut: true, undone: true, files: [file('a.ts')] }),
      { id: 'went-on-1', kind: 'notice', text: 'Went on after the app restarted' },
      edit('two', 'a.ts'),
      text('done'),
      end('t2', { files: [file('a.ts')] }),
    ])
    expect(files).toEqual(['a.ts'])
    expect(hunks).toEqual([['a.ts', 'two']])
  })

  it('are not those undone where the last edit had failed', () => {
    const { hunks } = changes([
      user('ask'),
      edit('one', 'a.ts'),
      edit('bad', 'a.ts', { state: 'failed' }),
      text('ok'),
      end('t1', { undone: true, files: [file('a.ts')] }),
      edit('two', 'a.ts'),
      text('done'),
      end('t2', { files: [file('a.ts')] }),
    ])
    expect(hunks).toEqual([['a.ts', 'two']])
  })

  it('leave out the undone part alone, and no change that still stands', () => {
    const list = [
      user('ask'),
      edit('one', 'a.ts'),
      text('ok'),
      end('t1', { files: [file('a.ts')] }),
      edit('two', 'b.ts'),
      text('so'),
      end('t2', { files: [file('b.ts')], undone: true }),
    ]
    const two = changes(list)
    expect(two.files).toEqual(['a.ts'])
    expect(two.end).not.toHaveProperty('undone')
    expect(changesOf(two.end)?.id).toBe('t1')
    const three = [...list, edit('three', 'c.ts'), text('x'), end('t3', { files: [file('c.ts')] })]
    expect(changes(three).files).toEqual(['a.ts', 'c.ts'])
    expect(changes(three).hunks).toEqual([
      ['a.ts', 'one'],
      ['c.ts', 'three'],
    ])
    expect(changesOf(changes(three).end)).toBeUndefined()
  })

  it('are shown as undone where nothing of them stands', () => {
    const list = [
      user('ask'),
      edit('one', 'a.ts'),
      text('ok'),
      end('t1', { files: [file('a.ts')], undone: true }),
      text('nothing more'),
      end('t2'),
    ]
    expect(changes(list).end.undone).toBe(true)
    expect(changes(list).files).toEqual(['a.ts'])
    const joined = asOneTurn(list).items
    expect(asOneTurn(joined).items).toBe(joined)
  })
})

describe('the line over a turn', () => {
  it('keeps its name as an older page brings the turn’s first part', () => {
    const late = [ran('2'), text('m'), ran('2b'), text('x'), end('t2')]
    const line = (list: ChatItem[]) => chatRowsOf(list).rows.find((row) => row.kind === 'work')?.id
    expect(line(late)).toBe('work:t2')
    expect(line([user('ask'), ran('1'), text('a'), end('t1'), ...late])).toBe('work:t2')
  })
})

describe('a run of steps', () => {
  it('keeps its name as a long chat’s earlier steps come in', () => {
    const late = [ran('3'), ran('4')]
    const name = (list: ChatItem[]) => chatRowsOf(list).rows.find((row) => row.kind === 'steps')
    expect(name(late)).toMatchObject({ id: '3' })
    expect(name([user('ask'), ran('1'), ran('2'), ...late])).toMatchObject({ id: '3' })
    // And two runs never have one name.
    const [all] = [[user('ask'), ran('1'), ran('2'), text('a'), ...late]]
    const ids = chatRowsOf(all).rows.flatMap((row) => (row.kind === 'steps' ? [row.id] : []))
    expect(ids).toEqual(['1', '3'])
  })
})

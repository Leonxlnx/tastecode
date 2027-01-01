import { describe, expect, it } from 'vitest'
import type { Item } from '@harness/contracts'
import { ThreadModel } from '../state/thread-model'
import {
  approvalView,
  buildRows,
  firstLine,
  partlyShown,
  plainly,
  questionsView,
  relative,
  rowView,
  sameRow,
  stepRuns,
  type Row,
} from './thread'

const step = (patch: Partial<Item> & Pick<Item, 'id' | 'type'>): Item => ({
  turnId: 't1',
  status: 'completed',
  createdAt: 1,
  ...patch,
})

describe('thread rows', () => {
  it('gives a short run one label and the turn clock, including while it waits', () => {
    const model = new ThreadModel()
    model.apply({
      type: 'turn.started',
      turn: { id: 't1', threadId: 'x', status: 'running', createdAt: 1_000 },
    })
    model.apply({
      type: 'item.completed',
      item: step({ id: 'u', type: 'message', role: 'user', text: 'Fix it' }),
    })
    model.apply({
      type: 'item.completed',
      item: step({ id: 'f', type: 'file_change', path: '/p/src/App.tsx' }),
    })
    model.apply({
      type: 'item.started',
      item: step({
        id: 'c',
        type: 'command',
        status: 'started',
        createdAt: 1234,
        command: 'npm test\n--watch',
      }),
    })
    const view = model.view()
    const rows = buildRows(view)
    expect(rows.map((row) => row.kind)).toEqual(['user', 'steps'])
    expect(rowView(rows[0]!, view)).toMatchObject({ kind: 'user', createdAt: 1 })
    expect(rowView(rows[1]!, view)).toMatchObject({
      kind: 'steps',
      live: true,
      summary: 'Running npm test',
      stepStartedAt: 1000,
      createdAt: 1,
      runs: [{ steps: [{ icon: 'edit' }, { icon: 'run', since: 1234 }] }],
    })
    model.apply({
      type: 'approval.requested',
      request: { id: 'ask', kind: 'command', command: 'npm test\n--watch', createdAt: 1240 },
    })
    const waiting = model.view()
    expect(rowView(buildRows(waiting)[1]!, waiting)).toMatchObject({
      summary: 'Waiting for you',
      runs: [{ steps: [{ icon: 'edit' }, { note: 'Needs you', running: false, since: null }] }],
    })
    expect(rowView(rows[1]!, view)).toMatchObject({
      runs: [{ steps: [{ icon: 'edit' }, { running: true }] }],
    })
  })

  it('keeps waiting edits and questions off the clock, then starts the command at approval', () => {
    const model = new ThreadModel()
    model.apply({
      type: 'turn.started',
      turn: { id: 't1', threadId: 'x', status: 'running', createdAt: 1000 },
    })
    for (const i of [
      step({ id: 'c', type: 'command', command: 'echo forecast' }),
      step({ id: 'f', type: 'file_change', path: 'src/main.ts', linesAdded: 1 }),
      step({ id: 'q', type: 'tool_call', text: 'AskUserQuestion\n{}' }),
    ])
      model.apply({ type: 'item.started', item: { ...i, status: 'started' } })
    model.apply({
      type: 'approval.requested',
      request: { id: 'c', kind: 'command', createdAt: 1200 },
    })
    model.apply({
      type: 'approval.requested',
      request: { id: 'edit', kind: 'file_change', path: 'src\\main.ts', createdAt: 1300 },
    })
    model.apply({
      type: 'user_input.requested',
      request: {
        id: 'question',
        turnId: 't1',
        createdAt: 1400,
        autoResolutionMs: null,
        questions: [],
      },
    })
    const view = model.view()
    expect(rowView(buildRows(view)[0]!, view)).toMatchObject({
      runs: [
        {
          steps: Array(3).fill({
            note: 'Needs you',
            running: false,
            since: null,
            added: null,
            removed: null,
          }),
        },
      ],
    })
    model.apply({ type: 'approval.resolved', id: 'c', resolvedAt: 45000 })
    const after = model.view()
    expect(rowView(buildRows(after)[0]!, after)).toMatchObject({
      runs: [
        { steps: [{ since: 45000, running: true }, { note: 'Needs you' }, { note: 'Needs you' }] },
      ],
    })
  })

  it('words finished work as one sentence with the turn’s duration', () => {
    const model = new ThreadModel()
    model.apply({
      type: 'turn.started',
      turn: { id: 't1', threadId: 'x', status: 'running', createdAt: 1_000 },
    })
    model.apply({
      type: 'item.completed',
      item: step({ id: 'a', type: 'file_change', path: 'a.ts' }),
    })
    model.apply({
      type: 'item.completed',
      item: step({ id: 'b', type: 'file_change', path: 'b.ts' }),
    })
    model.apply({
      type: 'item.completed',
      item: step({ id: 'c', type: 'command', command: 'ls', exitCode: 1 }),
    })
    model.apply({ type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 43_000 })
    const view = model.view()
    expect(rowView(buildRows(view)[0]!, view)).toMatchObject({
      summary: 'Worked for 42s · Edited 2 files, listed files, 1 failed',
      failed: false,
      runs: [{ steps: [{ icon: 'edit' }, { icon: 'edit' }, { failed: true, note: 'Failed' }] }],
    })
  })

  it('says what the agent waits for only while it does', () => {
    const wait = step({
      id: 'w',
      type: 'notice',
      status: 'started',
      text: 'Compacting the conversation',
    })
    const lines = (model: ThreadModel) => {
      const view = model.view()
      return buildRows(view).flatMap((row) => (row.kind === 'notice' ? [rowView(row, view)] : []))
    }
    const waiting = () => {
      const model = new ThreadModel()
      model.apply({
        type: 'turn.started',
        turn: { id: 't1', threadId: 'x', status: 'running', createdAt: 1_000 },
      })
      model.apply({ type: 'item.started', item: wait })
      expect(lines(model)).toMatchObject([{ text: 'Compacting the conversation' }])
      return model
    }
    // The turn ended in it: failed, or left open by a Stop.
    for (const status of ['failed', 'started'] as const) {
      const model = waiting()
      model.apply({ type: 'item.completed', item: { ...wait, status } })
      model.apply({
        type: 'turn.completed',
        turnId: 't1',
        status: 'interrupted',
        completedAt: 9_000,
      })
      expect(lines(model)).toEqual([])
      model.apply({
        type: 'turn.started',
        turn: { id: 't2', threadId: 'x', status: 'running', createdAt: 10_000 },
      })
      expect(lines(model)).toEqual([])
    }
    // How it went stays, and so does a line that never was a wait.
    const model = waiting()
    const said = 'Compacted the conversation: 168k tokens are now 21k'
    model.apply({ type: 'item.completed', item: { ...wait, status: 'completed', text: said } })
    model.apply({ type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 9_000 })
    expect(lines(model)).toMatchObject([{ text: said }])
  })

  it('folds a settled turn into one Worked for group above its answer, notes inside', () => {
    const model = new ThreadModel()
    const say = (id: string, text: string, createdAt: number) =>
      step({ id, type: 'message', role: 'assistant', text, createdAt })
    model.apply({
      type: 'turn.started',
      turn: { id: 't1', threadId: 'x', status: 'running', createdAt: 1_000 },
    })
    model.apply({
      type: 'item.completed',
      item: step({ id: 'u', type: 'message', role: 'user', text: 'Fix it' }),
    })
    model.apply({ type: 'item.completed', item: step({ id: 'r', type: 'reasoning', text: '' }) })
    model.apply({ type: 'item.completed', item: step({ id: 'a', type: 'command', command: 'ls' }) })
    model.apply({ type: 'item.completed', item: say('n', 'Found it, fixing now.', 2_000) })
    model.apply({
      type: 'item.completed',
      item: step({ id: 'b', type: 'file_change', path: 'a.ts' }),
    })
    model.apply({ type: 'item.completed', item: say('f', 'Fixed.', 3_000) })
    // The fold already has its final key, with the note between the two actions.
    const live = model.view()
    expect(buildRows({ ...live, running: true, activeTurnId: 't1' }).map((row) => row.key)).toEqual(
      ['u', 'work:t1', 'f'],
    )
    model.apply({ type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 199_000 })
    const view = model.view()
    const rows = buildRows(view)
    expect(rows.map((row) => row.key)).toEqual(['u', 'work:t1', 'f', 'files:t1'])
    expect(rowView(rows[1]!, view)).toMatchObject({
      summary: 'Worked for 3m 18s · Edited 1 file, listed files',
      runs: [
        { steps: [{ icon: 'run' }] },
        { steps: [{ icon: 'note', title: 'Found it, fixing now.' }] },
        { steps: [{ icon: 'edit' }] },
      ],
    })
  })

  it('keeps thoughts in the same fold through prose, streaming, and Stop', () => {
    const items = [
      step({ id: 'u', type: 'message', role: 'user' }),
      step({ id: 'r', type: 'reasoning', text: 'Check.', durationMs: 2000 }),
      step({ id: 'intro', type: 'message', role: 'assistant', text: 'Looking.' }),
      step({ id: 'c', type: 'command', command: 'npm test' }),
      step({ id: 'r2', type: 'reasoning', text: 'Done.', durationMs: 1000 }),
    ]
    const live = { ...new ThreadModel().view(), running: true, activeTurnId: 't1', items }
    const rows = buildRows(live)
    expect(rows.map((r) => r.key)).toEqual(['u', 'intro', 'work:t1'])
    expect(rowView(rows[2]!, live)).toMatchObject({
      summary: 'Thinking',
      runs: [{ steps: [{ title: 'Thought', time: '2s' }, { icon: 'run' }, { time: '1s' }] }],
    })
    const writing = (text: string) =>
      buildRows(live, [
        ...items,
        step({ id: 'answer', type: 'message', role: 'assistant', status: 'started', text }),
      ])[2]!
    expect(sameRow(writing('A'), writing('AB'))).toBe(true)
    expect(sameRow(rows[2]!, writing('A'))).toBe(false)
    const stopped = { ...live, running: false, turnStatus: { t1: 'interrupted' as const } }
    const end = buildRows(stopped)
    expect(end.map((r) => r.key)).toEqual(['u', 'intro', 'work:t1'])
    expect(rowView(end[2]!, stopped)).toMatchObject({ summary: 'Stopped · Ran 1 command' })
  })

  it('preserves the order of steps and notes without intermediate summaries', () => {
    const runs = stepRuns([
      step({ id: 'a', type: 'command', command: 'ls' }),
      step({ id: 'r', type: 'reasoning', text: 'Hm.' }),
      step({ id: 'b', type: 'command', command: 'pwd' }),
      step({ id: 'd', type: 'tool_call', text: 'Read\n{"file_path":"/x/a.ts"}' }),
      step({ id: 'n', type: 'message', role: 'assistant', text: 'Looked around.' }),
      step({ id: 't', type: 'reasoning', text: 'Which file?', durationMs: 12_000 }),
      step({ id: 'm', type: 'message', role: 'assistant', text: 'This one.' }),
      step({ id: 'c', type: 'file_change', path: 'a.ts' }),
    ])
    expect(runs.map((run) => [run.steps.map((entry) => entry.id)])).toEqual([
      [['a', 'r', 'b', 'd']],
      [['n']],
      [['t']],
      [['m']],
      [['c']],
    ])
  })

  it('knows which opened step shows only a part of its words', () => {
    const cut = { shortened: { text: 90_000 } }
    const items = [
      step({ id: 'alone', type: 'reasoning', text: 'Look at the tests', ...cut }),
      step({ id: 'note', type: 'message', role: 'assistant', text: 'The tests are old.' }),
      step({ id: 'log', type: 'command', command: 'npm test', ...cut }),
      step({ id: 'script', type: 'command', command: 'cat', shortened: { command: 9_000 } }),
      step({ id: 'thought', type: 'reasoning', text: 'Then fix them', ...cut }),
      step({ id: 'edit', type: 'file_change', path: '/p/a.ts', ...cut }),
      step({
        id: 'agent',
        type: 'tool_call',
        subagent: { id: 'r', name: 'Reviewer', summary: 'Fine', state: 'completed' },
        shortened: { summary: 9_000 },
      }),
    ]
    const row = { key: 'work', kind: 'steps', items, live: false, settled: true, turnId: 't1' }
    const opened = (part: string) => partlyShown(row as Row, part)
    expect(items.map(({ id }) => opened(`step:${id}`))).toEqual([
      'alone',
      undefined,
      'log',
      'script',
      'thought',
      'edit',
      'agent',
    ])
    expect(opened('run:alone')).toBeUndefined()
    expect(opened('run:log')).toBeUndefined()
    expect(opened('step:gone')).toBeUndefined()
  })

  it('cuts a long line before an emoji', () => {
    expect(firstLine(`${'a'.repeat(119)}🎉 and more`)).toBe(`${'a'.repeat(119)}…`)
  })
})

describe('approvals', () => {
  it('keeps multiline commands and the exact working folder even at the project root', () => {
    const command = 'echo first\n'.repeat(1000) + 'echo last'
    const request = { id: 'a', kind: 'command', command, cwd: '/tmp/demo', createdAt: 1 } as const
    expect(approvalView(request, '/tmp/demo')).toMatchObject({
      subject: command,
      folder: '/tmp/demo',
      where: null,
    })
    expect(approvalView({ ...request, cwd: undefined }, '/tmp/demo').folder).toBeNull()
  })

  it('writes out characters that would hide in a command or turn it around', () => {
    const command = 'echo safe \u202Egnp.x\u202C\u200B && rm -rf ~\u001B[8m'
    const { subject } = approvalView({ id: 'h', kind: 'command', command, createdAt: 1 }, null)
    expect(subject).toBe('echo safe <U+202E>gnp.x<U+202C><U+200B> && rm -rf ~<U+001B>[8m')
    expect(plainly('one\r\n\ttwo ⚠️ café 東京')).toBe('one\n\ttwo ⚠️ café 東京')
  })

  it('never substitutes a path for a missing command', () => {
    const request = { id: 'c', kind: 'command', path: '/tmp/demo', createdAt: 1 } as const
    expect(approvalView(request, null)).toMatchObject({ subject: null, path: request.path })
  })

  it('names a file from the project folder, through macOS’s /private paths', () => {
    expect(relative('/private/tmp/demo/notes.md', '/tmp/demo')).toBe('notes.md')
    expect(relative('C:\\work\\app\\src\\a.ts', 'C:\\work\\app')).toBe('src\\a.ts')
    expect(relative('/etc/hosts', '/tmp/demo')).toBe('/etc/hosts')
  })

  it('drops a reason that only repeats the file and names a working folder elsewhere', () => {
    expect(
      approvalView(
        {
          id: 'a',
          kind: 'file_change',
          path: '/tmp/demo/notes.md',
          reason: 'notes.md',
          createdAt: 1,
        },
        '/tmp/demo',
      ),
    ).toEqual({
      id: 'a',
      title: 'Change this file?',
      kind: 'file_change',
      path: '/tmp/demo/notes.md',
      folder: null,
      subject: 'notes.md',
      reason: null,
      where: null,
    })
    expect(
      approvalView(
        {
          id: 'b',
          kind: 'command',
          command: 'rm -rf build',
          cwd: '/tmp/demo/web',
          reason: 'Clean',
          createdAt: 1,
        },
        '/tmp/demo',
      ),
    ).toEqual({
      id: 'b',
      title: 'Run this command?',
      kind: 'command',
      path: null,
      folder: '/tmp/demo/web',
      subject: 'rm -rf build',
      reason: 'Clean',
      where: 'web',
    })
  })
})

describe('questions', () => {
  it('asks a repeated id once, so a secret answer never opens in a plain field', () => {
    const one = { header: 'Key', question: 'API key?', allowOther: true, options: null }
    const view = questionsView({
      id: 'q',
      turnId: 't1',
      autoResolutionMs: null,
      createdAt: 1,
      questions: [
        { ...one, id: 'same', secret: true },
        { ...one, id: 'same', secret: false },
        { ...one, id: 'other', secret: false },
      ],
    })
    expect(view.questions.map(({ id, secret }) => [id, secret])).toEqual([
      ['same', true],
      ['other', false],
    ])
  })
})

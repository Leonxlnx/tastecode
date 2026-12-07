import { describe, expect, it } from 'vitest'
import type { Item } from '@harness/contracts'
import {
  activityGroupAt,
  createThreadProjector,
  neighbourTurn,
  pendingSteerIndex,
  projectThreadItems,
  type ThreadProjection,
  type TurnActivityGroup,
  type TurnTiming,
} from './turns.js'

const item = (id: string, turnId: string): Item => ({
  id,
  turnId,
  type: 'message',
  status: 'completed',
  createdAt: 0,
})

const turnsOf = (items: Item[]) => projectThreadItems(items).turns
const presentationsOf = (items: Item[], turnTiming?: TurnTiming) =>
  projectThreadItems(items, turnTiming).presentations

describe('turn boundaries', () => {
  it('finds an activity range without scanning earlier groups', () => {
    const groups: TurnActivityGroup[] = [
      { items: [], firstIndex: 2, lastIndex: 4, elapsedMs: 0 },
      { items: [], firstIndex: 8, lastIndex: 12, elapsedMs: 0 },
      { items: [], firstIndex: 20, lastIndex: 20, elapsedMs: 0 },
    ]

    expect(activityGroupAt(groups, 3)).toBe(groups[0])
    expect(activityGroupAt(groups, 10)).toBe(groups[1])
    expect(activityGroupAt(groups, 20)).toBe(groups[2])
    expect(activityGroupAt(groups, 7)).toBeUndefined()
    expect(activityGroupAt(groups, 21)).toBeUndefined()
  })

  it('groups consecutive items of the same turn', () => {
    const turns = turnsOf([
      item('a', 't1'),
      item('b', 't1'),
      item('c', 't2'),
      item('d', 't2'),
      item('e', 't2'),
    ])
    expect(turns.map((t) => [t.index, t.count])).toEqual([
      [0, 2],
      [2, 3],
    ])
  })

  it('gives an un-sent local echo its own boundary', () => {
    // It has no turn id yet but still visually starts a turn; folding it into
    // the previous one would make "previous turn" skip it.
    const turns = turnsOf([item('a', 't1'), item('local', ''), item('b', 't2')])
    expect(turns).toHaveLength(3)
  })

  it('walks to the neighbouring turn', () => {
    const turns = turnsOf([item('a', 't1'), item('b', 't1'), item('c', 't2'), item('d', 't3')])
    expect(neighbourTurn(turns, 0, 'next')).toBe(2)
    expect(neighbourTurn(turns, 2, 'next')).toBe(3)
    expect(neighbourTurn(turns, 3, 'next')).toBeUndefined()
    expect(neighbourTurn(turns, 3, 'prev')).toBe(2)
    expect(neighbourTurn(turns, 0, 'prev')).toBeUndefined()
  })

  it('returns to the start of the turn you are inside before skipping past it', () => {
    const turns = turnsOf([item('a', 't1'), item('b', 't2'), item('c', 't2'), item('d', 't2')])
    // Standing on the third item of t2, "previous" is the start of t2.
    expect(neighbourTurn(turns, 3, 'prev')).toBe(1)
  })

  it('folds reasoning and tool activity into one completed work summary', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', createdAt: 1_000 },
      {
        ...item('reasoning', 't1'),
        type: 'reasoning',
        text: 'Inspecting',
        createdAt: 2_000,
      },
      {
        ...item('command', 't1'),
        type: 'command',
        command: 'pnpm test',
        createdAt: 3_000,
      },
      { ...item('answer', 't1'), role: 'assistant', text: 'Done.', createdAt: 7_500 },
    ]

    expect(presentationsOf(items).get('t1')).toMatchObject({
      activityGroups: [{ items: [items[1], items[2]], firstIndex: 1 }],
      responseText: 'Done.',
      firstResponseIndex: 1,
      finalAnswerIndex: 3,
      elapsedMs: 6_500,
      complete: true,
    })
  })

  it('settles a stopped turn like a finished one, around the text it reached', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', createdAt: 1_000 },
      {
        ...item('note', 't1'),
        role: 'assistant',
        phase: 'commentary',
        status: 'started',
        text: 'Reading the handler first.',
        createdAt: 1_500,
      },
      { ...item('command', 't1'), type: 'command', status: 'started', createdAt: 2_000 },
      {
        ...item('answer', 't1'),
        role: 'assistant',
        phase: 'final_answer',
        status: 'started',
        text: 'The handler charges before it',
        createdAt: 3_000,
      },
    ]
    const timing = { t1: { startedAt: 1_000, completedAt: 5_000, interrupted: true as const } }

    expect(presentationsOf(items, timing).get('t1')).toMatchObject({
      activityGroups: [{ items: [items[1], items[2]], firstIndex: 1, lastIndex: 2 }],
      responseText: 'The handler charges before it',
      finalAnswerIndex: 3,
      elapsedMs: 4_000,
      complete: true,
      stopped: true,
      endIndex: 3,
      lastIndex: 3,
    })
    // While it still runs, the same items stay live and unfolded.
    expect(
      projectThreadItems(items, { t1: { startedAt: 1_000 } }, 't1').presentations.get('t1'),
    ).toMatchObject({ complete: false, stopped: false, finalAnswerIndex: undefined })
  })

  it('ends a stopped turn at its work or its prompt when no answer came', () => {
    const timing = { t1: { startedAt: 1_000, completedAt: 3_000, interrupted: true as const } }
    const working: Item[] = [
      { ...item('user', 't1'), role: 'user' },
      {
        ...item('update', 't1'),
        role: 'assistant',
        status: 'started',
        text: 'Checking the tests.',
      },
      { ...item('command', 't1'), type: 'command', status: 'started' },
    ]
    // Narration before an interrupted tool call is work, not the answer.
    expect(presentationsOf(working, timing).get('t1')).toMatchObject({
      activityGroups: [{ items: [working[1], working[2]], firstIndex: 1 }],
      finalAnswerIndex: undefined,
      complete: true,
      endIndex: 1,
    })

    const silent: Item[] = [
      { ...item('user', 't1'), role: 'user' },
      { ...item('thinking', 't1'), type: 'reasoning', status: 'started' },
    ]
    expect(presentationsOf(silent, timing).get('t1')).toMatchObject({
      activityGroups: [],
      complete: true,
      stopped: true,
      endIndex: 0,
      lastIndex: 1,
    })
  })

  it('falls back to item timestamps when a durable boundary is incomplete', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', createdAt: 35_000 },
      { ...item('answer', 't1'), role: 'assistant', text: 'Done.', createdAt: 38_000 },
    ]

    expect(presentationsOf(items, { t1: { startedAt: 1_000 } }).get('t1')?.elapsedMs).toBe(3_000)
  })

  it('uses durable completion instead of the final item as the elapsed endpoint', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', createdAt: 1_000 },
      { ...item('answer', 't1'), role: 'assistant', text: 'Done.', createdAt: 4_000 },
    ]

    expect(
      presentationsOf(items, { t1: { startedAt: 1_000, completedAt: 32_000 } }).get('t1')
        ?.elapsedMs,
    ).toBe(31_000)
  })

  it('does not compact activity while the turn is still streaming', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user' },
      { ...item('command', 't1'), type: 'command', status: 'started' },
    ]

    expect(presentationsOf(items).get('t1')?.complete).toBe(false)
  })

  it('keeps the active turn in live batches between tool calls', () => {
    // Unphased narration reads as a legacy final answer once no tool is running.
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Build it.' },
      { ...item('command-1', 't1'), type: 'command', command: 'ls' },
      { ...item('update', 't1'), role: 'assistant', text: 'Reading the blueprint.' },
      { ...item('command-2', 't1'), type: 'command', command: 'cat blueprint.md' },
    ]

    expect(projectThreadItems(items, {}, 't1').presentations.get('t1')).toMatchObject({
      activityGroups: [
        { items: [items[1]], firstIndex: 1, lastIndex: 1 },
        { items: [items[3]], firstIndex: 3, lastIndex: 3 },
      ],
      finalAnswerIndex: 2,
      complete: false,
    })
    expect(presentationsOf(items).get('t1')?.complete).toBe(true)
  })

  it('only compacts repeated settled reasoning when no answer exists', () => {
    const reasoning = (id: string, status: Item['status'] = 'completed'): Item => ({
      ...item(id, 't1'),
      type: 'reasoning',
      status,
    })

    expect(presentationsOf([reasoning('one')]).get('t1')?.complete).toBe(false)
    expect(
      presentationsOf([reasoning('one'), reasoning('two', 'started')]).get('t1')?.complete,
    ).toBe(false)
    expect(
      presentationsOf([
        reasoning('one'),
        { ...item('command', 't1'), type: 'command', command: 'pnpm test' },
      ]).get('t1')?.complete,
    ).toBe(false)
  })

  it('collects activity around assistant narration into one disclosure', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Fix it.' },
      { ...item('update-1', 't1'), role: 'assistant', text: 'I found the cause.' },
      { ...item('command', 't1'), type: 'command', command: 'pnpm test' },
      { ...item('update-2', 't1'), role: 'assistant', text: 'The focused test passes.' },
      { ...item('files', 't1'), type: 'file_change', text: '2 files changed' },
      { ...item('answer', 't1'), role: 'assistant', text: 'Fixed.' },
    ]

    expect(presentationsOf(items).get('t1')).toMatchObject({
      activityGroups: [{ items: [items[1], items[2], items[3], items[4]], firstIndex: 1 }],
      responseText: 'Fixed.',
      finalAnswerIndex: 5,
      complete: true,
    })
  })

  it('keeps one activity group across empty reasoning placeholders', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Fix it.' },
      { ...item('command-1', 't1'), type: 'command', command: 'git status --short' },
      { ...item('blank-1', 't1'), type: 'reasoning' },
      { ...item('files', 't1'), type: 'file_change', text: '2 files changed' },
      { ...item('blank-2', 't1'), type: 'reasoning', text: '   ' },
      { ...item('command-2', 't1'), type: 'command', command: 'pnpm test' },
      { ...item('summary', 't1'), type: 'reasoning', text: 'Reviewing test results' },
      { ...item('answer', 't1'), role: 'assistant', text: 'Fixed.' },
    ]

    expect(presentationsOf(items).get('t1')?.activityGroups).toMatchObject([
      {
        items: [items[1], items[3], items[5], items[6]],
        firstIndex: 1,
        lastIndex: 6,
      },
    ])
  })

  it('keeps the live timer reset while the completed disclosure uses total turn time', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Fix it.', createdAt: 1_000 },
      { ...item('thinking', 't1'), type: 'reasoning', createdAt: 2_000 },
      {
        ...item('update', 't1'),
        role: 'assistant',
        phase: 'commentary',
        text: 'I found the cause.',
        createdAt: 5_000,
      },
      { ...item('command', 't1'), type: 'command', command: 'pnpm test', createdAt: 6_000 },
      {
        ...item('answer', 't1'),
        role: 'assistant',
        phase: 'final_answer',
        text: 'Fixed.',
        createdAt: 13_000,
      },
    ]

    const presentation = presentationsOf(items, {
      t1: { startedAt: 1_000, completedAt: 14_000 },
    }).get('t1')

    expect(presentation?.activityGroups.map(({ elapsedMs }) => elapsedMs)).toEqual([13_000])
    expect(presentation?.activityGroups[0]?.items).toEqual([items[2], items[3]])
    expect(presentation?.workStartedAt).toBe(13_000)
  })

  it('prefers the explicit final-answer phase over a later commentary message', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Fix it.' },
      {
        ...item('answer', 't1'),
        role: 'assistant',
        phase: 'final_answer',
        text: 'Fixed.',
      },
      {
        ...item('late-update', 't1'),
        role: 'assistant',
        phase: 'commentary',
        text: 'The verification also finished.',
      },
    ]

    expect(presentationsOf(items).get('t1')).toMatchObject({
      responseText: 'Fixed.',
      finalAnswerIndex: 1,
      complete: true,
    })
  })

  it('uses the last unphased assistant message only as a legacy final-answer fallback', () => {
    const legacy: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Fix it.' },
      { ...item('update', 't1'), role: 'assistant', text: 'Checking.' },
      { ...item('answer', 't1'), role: 'assistant', text: 'Fixed.' },
    ]
    const commentaryOnly: Item[] = [
      { ...item('user', 't2'), role: 'user', text: 'Fix it.' },
      {
        ...item('update', 't2'),
        role: 'assistant',
        phase: 'commentary',
        text: 'Still checking.',
      },
    ]

    expect(presentationsOf(legacy).get('t1')).toMatchObject({
      responseText: 'Fixed.',
      finalAnswerIndex: 2,
      complete: true,
    })
    expect(presentationsOf(commentaryOnly).get('t2')).toMatchObject({
      responseText: '',
      finalAnswerIndex: undefined,
      complete: false,
    })
  })

  it('does not treat persisted Design progress notes as final answers', () => {
    const items: Item[] = [
      { ...item('user', 'brief-turn'), role: 'user', text: 'Design a site.' },
      { ...item('design-activity-1', 'brief-turn'), type: 'tool_call', text: 'design:brief' },
      {
        ...item('design-note-first', 'brief-turn'),
        role: 'assistant',
        text: 'I have a few questions before designing.',
      },
      { ...item('design-activity-2', 'build-turn'), type: 'tool_call', text: 'design:build' },
      {
        ...item('design-note-second', 'build-turn'),
        role: 'assistant',
        text: 'Brief locked in. Starting the design.',
      },
      {
        ...item('design-complete-old', 'complete-turn'),
        role: 'assistant',
        text: 'Website built. Preview ready.',
      },
    ]

    expect(presentationsOf(items).get('brief-turn')).toMatchObject({
      responseText: '',
      finalAnswerIndex: undefined,
      complete: false,
    })
    expect(presentationsOf(items).get('build-turn')).toMatchObject({
      responseText: '',
      finalAnswerIndex: undefined,
      complete: false,
    })
    expect(presentationsOf(items).get('complete-turn')).toMatchObject({
      responseText: 'Website built. Preview ready.',
      finalAnswerIndex: 5,
      complete: true,
    })
  })

  it('projects completed items identically after durable history replay', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user' },
      { ...item('command', 't1'), type: 'command', command: 'pnpm test' },
      {
        ...item('answer', 't1'),
        role: 'assistant',
        phase: 'final_answer',
        text: 'Done.',
      },
    ]

    expect(presentationsOf(items.map((entry) => ({ ...entry })))).toEqual(presentationsOf(items))
  })

  it('reuses transcript layout while only the live answer text changes', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Question' },
      {
        ...item('answer', 't1'),
        role: 'assistant',
        status: 'started',
        text: 'Hel',
      },
    ]
    const initial = project(items)
    const streamed = project([items[0]!, { ...items[1]!, text: 'Hello' }])

    expect(streamed).toBe(initial)
  })

  it('reuses an immutable transcript projection across session switches', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Question' },
      { ...item('answer', 't1'), role: 'assistant', text: 'Answer' },
    ]
    const initial = createThreadProjector()(items)
    const reopened = createThreadProjector()(items)

    expect(reopened).toBe(initial)
  })

  it('rebuilds transcript layout when a streamed answer completes or history is replaced', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Question' },
      {
        ...item('answer', 't1'),
        role: 'assistant',
        status: 'started',
        text: 'Hello',
      },
    ]
    const initial = project(items)
    const completed = project([items[0]!, { ...items[1]!, status: 'completed', text: 'Hello.' }])
    const replaced = project(items.map((entry) => ({ ...entry })))

    expect(completed).not.toBe(initial)
    expect(completed.presentations.get('t1')?.responseText).toBe('Hello.')
    expect(replaced).not.toBe(completed)
  })

  it('reprojects only the changed tail turn without changing its result', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('old-user', 'old'), role: 'user', text: 'Old question' },
      { ...item('old-answer', 'old'), role: 'assistant', text: 'Old answer' },
      { ...item('user', 'active'), role: 'user', text: 'New question' },
      {
        ...item('tool', 'active'),
        type: 'tool_call',
        status: 'started',
        text: 'Reading files',
      },
    ]
    const initial = project(items)
    const appendedItems = [
      ...items,
      { ...item('answer', 'active'), role: 'assistant' as const, text: 'Done.' },
    ]
    const appended = project(appendedItems)
    const completedItems = [
      ...appendedItems.slice(0, -1),
      { ...appendedItems.at(-1)!, status: 'completed' as const, text: 'Done.' },
    ]
    const completed = project(completedItems)

    expect(appended).toEqual({
      turns: turnsOf(appendedItems),
      presentations: presentationsOf(appendedItems),
    })
    expect(completed).toEqual({
      turns: turnsOf(completedItems),
      presentations: presentationsOf(completedItems),
    })
    expect(appended.presentations.get('old')).toBe(initial.presentations.get('old'))
    expect(completed.presentations.get('old')).toBe(initial.presentations.get('old'))
  })

  it('reprojects only the last turn when a tool call before its last row completes', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('old-user', 'old'), role: 'user', text: 'Old question' },
      { ...item('old-answer', 'old'), role: 'assistant', text: 'Old answer' },
      { ...item('user', 'active'), role: 'user', text: 'New question' },
      { ...item('read', 'active'), type: 'tool_call', status: 'started', text: 'Read a.ts' },
      { ...item('grep', 'active'), type: 'tool_call', status: 'started', text: 'Grep b' },
    ]
    const initial = project(items, undefined, 'active')
    // Parallel tool calls: the first one completes while the second is still the last row.
    const completedItems = [...items]
    completedItems[3] = { ...items[3]!, status: 'completed' }
    const completed = project(completedItems, undefined, 'active')

    expect(completed).toEqual(projectThreadItems(completedItems, undefined, 'active'))
    expect(completed.presentations.get('old')).toBe(initial.presentations.get('old'))
  })

  it('reprojects only the last turn when a row follows one that was still streaming', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('old-user', 'old'), role: 'user', text: 'Old question' },
      { ...item('old-answer', 'old'), role: 'assistant', text: 'Old answer' },
      { ...item('user', 'active'), role: 'user', text: 'New question' },
      { ...item('answer', 'active'), role: 'assistant', status: 'started', text: 'Hel' },
    ]
    const initial = project(items, undefined, 'active')
    // The streaming row is replaced as it settles, and the next row arrives with it.
    const nextItems: Item[] = [
      ...items.slice(0, -1),
      { ...items[3]!, status: 'completed', text: 'Hello.' },
      { ...item('tool', 'active'), type: 'tool_call', status: 'started', text: 'Read a.ts' },
    ]
    const next = project(nextItems, undefined, 'active')

    expect(next).toEqual(projectThreadItems(nextItems, undefined, 'active'))
    expect(next.presentations.get('old')).toBe(initial.presentations.get('old'))
  })

  it('still projects every turn again when an earlier turn changed', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('old-user', 'old'), role: 'user', text: 'Old question' },
      { ...item('old-answer', 'old'), role: 'assistant', text: 'Old answer' },
      { ...item('user', 'active'), role: 'user', text: 'New question' },
      { ...item('tool', 'active'), type: 'tool_call', status: 'started', text: 'Read a.ts' },
    ]
    project(items, undefined, 'active')
    const editedItems = [...items]
    editedItems[1] = { ...items[1]!, text: 'Old answer, edited' }
    editedItems[3] = { ...items[3]!, status: 'completed' }

    expect(project(editedItems, undefined, 'active')).toEqual(
      projectThreadItems(editedItems, undefined, 'active'),
    )
  })

  it('keeps a running turn whole around a steered prompt the server has not confirmed', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('old-user', 'old'), role: 'user', text: 'Old question' },
      { ...item('old-answer', 'old'), role: 'assistant', text: 'Old answer' },
      { ...item('user', 'active'), role: 'user', text: 'New question' },
      { ...item('tool', 'active'), type: 'tool_call', text: 'Reading files' },
      { ...item('note', 'active'), role: 'assistant', phase: 'commentary', text: 'Looking.' },
    ]
    const steer: Item = { ...item('local:steer', ''), role: 'user', text: 'Use pnpm' }
    const next: Item = { ...item('next', 'active'), type: 'tool_call', status: 'started' }
    const confirmed: Item = { ...steer, turnId: 'active' }
    const expectFull = (projected: ThreadProjection, of: Item[]) =>
      expect(projected).toEqual({ turns: turnsOf(of), presentations: presentationsOf(of) })

    const initial = project(items, undefined, 'active')
    const echoed = [...items, steer]
    expectFull(project(echoed, undefined, 'active'), echoed)

    // The agent goes on before the server confirms the steer.
    const continued = [...echoed, next]
    const projected = project(continued, undefined, 'active')
    expectFull(projected, continued)
    expect(projected.presentations.get('active')?.firstResponseIndex).toBe(3)
    expect(projected.presentations.get('old')).toBe(initial.presentations.get('old'))

    // The server confirms it as the transcript's last row, then the agent goes on.
    const restart = createThreadProjector()
    restart(echoed, undefined, 'active')
    const confirmedItems = [...items, confirmed]
    const afterConfirm = restart(confirmedItems, undefined, 'active')
    expectFull(afterConfirm, confirmedItems)
    expect(afterConfirm.presentations.get('active')?.firstResponseIndex).toBe(3)
    const answered = [...confirmedItems, next]
    expectFull(restart(answered, undefined, 'active'), answered)
  })

  it('rebuilds presentations when durable timing changes', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('old-user', 'old'), role: 'user', text: 'Old question' },
      { ...item('old-answer', 'old'), role: 'assistant', text: 'Old answer' },
      { ...item('user', 'active'), role: 'user', text: 'New question' },
      { ...item('answer', 'active'), role: 'assistant', text: 'New answer' },
    ]
    const initialTiming = { old: { startedAt: 0, completedAt: 10 }, active: { startedAt: 20 } }
    const initial = project(items, initialTiming)
    const completedTiming = {
      ...initialTiming,
      active: { startedAt: 20, completedAt: 50 },
    }
    const completed = project(items, completedTiming)

    expect(completed).toEqual({
      turns: turnsOf(items),
      presentations: presentationsOf(items, completedTiming),
    })
    expect(completed).not.toBe(initial)
    expect(completed.presentations.get('active')?.elapsedMs).toBe(30)
  })

  it('compacts a turn once it is no longer active', () => {
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Question' },
      { ...item('command', 't1'), type: 'command', command: 'pnpm test' },
      { ...item('answer', 't1'), role: 'assistant', text: 'Done.' },
    ]
    const timing = { t1: { startedAt: 0 } }
    const project = createThreadProjector()
    const running = project(items, timing, 't1')
    const finished = project(items, timing)
    const reopened = createThreadProjector()(items, timing)

    expect(running.presentations.get('t1')?.complete).toBe(false)
    expect(finished).toEqual(projectThreadItems(items, timing))
    expect(finished.presentations.get('t1')?.complete).toBe(true)
    expect(reopened.presentations.get('t1')?.complete).toBe(true)
  })

  it('reuses the layout when the active turn has no items yet', () => {
    const project = createThreadProjector()
    const items: Item[] = [
      { ...item('user', 't1'), role: 'user', text: 'Question' },
      { ...item('answer', 't1'), role: 'assistant', text: 'Answer' },
    ]
    const idle = project(items)

    expect(project(items, undefined, 'local-turn:1')).toBe(idle)
  })

  it('matches a full projection after any sequence of transcript changes', () => {
    // Deterministic, so a failure names a sequence that can be replayed.
    let seed = 7
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed % below
    }
    const kinds: Array<Pick<Item, 'type' | 'role' | 'phase'>> = [
      { type: 'message', role: 'assistant' },
      { type: 'message', role: 'assistant', phase: 'commentary' },
      { type: 'tool_call' },
      { type: 'command' },
      { type: 'reasoning' },
    ]
    for (let sequence = 0; sequence < 200; sequence += 1) {
      const project = createThreadProjector()
      let items: Item[] = []
      let turn = 0
      let rowId = 0
      // The turn each steer echo was sent into, which the server confirms it as.
      const steeredInto = new Map<string, string>()
      const row = (turnId: string, fields: Partial<Item>): Item => ({
        ...item(`row-${(rowId += 1)}`, turnId),
        status: random(2) === 0 ? 'started' : 'completed',
        text: `text ${rowId}`,
        ...fields,
      })
      for (let step = 0; step < 30; step += 1) {
        const lastTurn = `turn-${turn}`
        const operation = items.length === 0 ? 0 : random(7)
        if (operation === 0) {
          turn += 1
          items = [...items, row(`turn-${turn}`, { role: 'user', status: 'completed' })]
        } else if (operation <= 2) {
          items = [...items, row(lastTurn, kinds[random(kinds.length)]!)]
        } else if (operation === 3) {
          // A steer echo without a turn id, confirmed later by operation 5.
          const echo = row('', { role: 'user', status: 'completed' })
          steeredInto.set(echo.id, lastTurn)
          items = [...items, echo]
        } else {
          const index =
            operation === 6
              ? random(items.length)
              : items.length - 1 - random(Math.min(3, items.length))
          const changed = items[index]!
          const fields: Partial<Item> =
            operation === 5 && changed.turnId === ''
              ? { turnId: steeredInto.get(changed.id)! }
              : { status: 'completed', text: `${changed.text ?? ''}+` }
          items = items.map((entry, at) => (at === index ? { ...entry, ...fields } : entry))
          if (random(2) === 0) items = [...items, row(lastTurn, kinds[random(kinds.length)]!)]
        }
        const active = random(3) === 0 ? undefined : `turn-${turn}`
        expect(project(items, undefined, active), `sequence ${sequence}, step ${step}`).toEqual(
          projectThreadItems(items, undefined, active),
        )
      }
    }
  })
})

describe('pending steer', () => {
  const message = (id: string, turnId: string, role: 'user' | 'assistant', text = id): Item => ({
    id,
    turnId,
    type: 'message',
    role,
    status: 'completed',
    text,
    createdAt: 0,
  })
  const reasoning = (id: string, text?: string): Item => ({
    id,
    turnId: 'turn-1',
    type: 'reasoning',
    status: 'started',
    ...(text === undefined ? {} : { text }),
    createdAt: 0,
  })
  const prompt = message('prompt', 'turn-1', 'user')
  const reply = message('reply', 'turn-1', 'assistant')

  it('finds a prompt sent after the first response while it ends the transcript', () => {
    const local = message('local:steer', '', 'user')
    const echoed = message('local:steer', 'turn-1', 'user')

    expect(pendingSteerIndex([prompt, reply, local], 1)).toBe(2)
    expect(pendingSteerIndex([prompt, reply, echoed], 1)).toBe(2)
    expect(pendingSteerIndex([prompt, reply, echoed, message('again', '', 'user')], 1)).toBe(3)
  })

  it('looks past reasoning that shows nothing yet', () => {
    const steer = message('steer', 'turn-1', 'user')

    expect(pendingSteerIndex([prompt, reply, steer, reasoning('r1')], 1)).toBe(2)
    expect(pendingSteerIndex([prompt, reply, steer, reasoning('r1', '  ')], 1)).toBe(2)
    expect(pendingSteerIndex([prompt, reply, steer, reasoning('r1', 'Reading')], 1)).toBeUndefined()
  })

  it('ends once the agent adds anything after the prompt', () => {
    const steer = message('steer', 'turn-1', 'user')
    const answer = { ...message('answer', 'turn-1', 'assistant', ''), status: 'started' as const }
    const error: Item = {
      id: 'error',
      turnId: '',
      type: 'error',
      status: 'completed',
      text: 'Chat failed',
      createdAt: 0,
    }

    expect(pendingSteerIndex([prompt, reply, steer, answer], 1)).toBeUndefined()
    expect(pendingSteerIndex([prompt, reply, steer, error], 1)).toBeUndefined()
  })

  it('leaves the prompt that opened the turn to the working rail', () => {
    expect(pendingSteerIndex([prompt], 0)).toBeUndefined()
    expect(pendingSteerIndex([prompt, reply], 1)).toBeUndefined()
    expect(pendingSteerIndex([], 0)).toBeUndefined()
  })
})

describe('HTML previews in a turn', () => {
  it('keep a shown page out of the folded work so it stays in view', () => {
    const items: Item[] = [
      { ...item('prompt', 't1'), role: 'user', text: 'Five iterations' },
      { ...item('write', 't1'), type: 'file_change', path: '/tmp/i.html', createdAt: 1 },
      {
        ...item('show', 't1'),
        type: 'tool_call',
        text: 'mcp__tastecode__show_html\n{"path":"/tmp/i.html"}\nShown in the chat.',
        createdAt: 2,
      },
      { ...item('check', 't1'), type: 'command', command: 'ls', createdAt: 3 },
      { ...item('answer', 't1'), role: 'assistant', text: 'Five directions.', createdAt: 4 },
    ]

    const presentation = presentationsOf(items).get('t1')
    expect(presentation?.finalAnswerIndex).toBe(4)
    expect(presentation?.activityGroups).toHaveLength(1)
    expect(presentation?.activityGroups[0]?.items).toEqual([items[1], items[3]])
    expect(presentation?.activityGroups[0]?.items).not.toContain(items[2])
  })
})

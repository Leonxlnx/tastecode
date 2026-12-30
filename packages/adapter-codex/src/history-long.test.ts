import { appendFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DomainEvent } from '@harness/contracts'
import { createCodexHistorySource, type CodexHistoryOptions } from './history.js'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

let clock = Date.parse('2026-12-01T10:00:00.000Z')
const record = (type: string, payload: unknown) => {
  clock += 1000
  return { timestamp: new Date(clock).toISOString(), type, payload }
}
const event = (payload: unknown) => record('event_msg', payload)
const lines = (records: unknown[]) => records.map((one) => `${JSON.stringify(one)}\n`).join('')
const start = (turn_id: string) => event({ type: 'task_started', turn_id })
const end = (turn_id: string) => event({ type: 'task_complete', turn_id })
const say = (message: string) => event({ type: 'user_message', message })
/** A command as Codex saves it: its call, its output, and the finished step. */
const run = (turn_id: string, id: string, output = id) => [
  record('response_item', {
    type: 'function_call',
    call_id: id,
    name: 'exec_command',
    arguments: JSON.stringify({ cmd: `run ${id}` }),
  }),
  record('response_item', { type: 'function_call_output', call_id: id, output }),
  event({
    type: 'item_completed',
    turn_id,
    item: {
      type: 'CommandExecution',
      id,
      command: ['run', id],
      aggregated_output: output,
      exit_code: 0,
      status: 'completed',
    },
  }),
]
const turn = (id: string, steps: number, output?: string) => [
  start(id),
  say(`Do ${id}`),
  ...Array.from({ length: steps }, (_, at) => run(id, `${id}-${at}`, output)).flat(),
]

async function saved(records: unknown[], limits: Omit<CodexHistoryOptions, 'codexHome'> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codex-long-'))
  roots.push(root)
  const folder = path.join(root, 'sessions', '2026', '12', '01')
  await mkdir(folder, { recursive: true })
  const file = path.join(folder, 'rollout-2026-12-01T10-00-00-long.jsonl')
  await writeFile(
    file,
    lines([record('session_meta', { id: 'long', cwd: '/project', timestamp: clock }), ...records]),
  )
  const source = createCodexHistorySource({ codexHome: root, longSessionBytes: 0, ...limits })
  const list = async () => (await source.list())[0]!
  return { file, source, list, add: (more: unknown[]) => appendFile(file, lines(more)) }
}

const turnOf = (event: DomainEvent) =>
  event.type === 'turn.started'
    ? event.turn.id
    : event.type === 'item.completed'
      ? event.item.turnId
      : 'turnId' in event
        ? event.turnId
        : undefined
/** The events of these turns, and those of none. */
const only = (events: DomainEvent[], ...turns: string[]) =>
  events.filter((event) => {
    const id = turnOf(event)
    return id === undefined || turns.includes(id)
  })
const steps = (events: DomainEvent[]) =>
  events.flatMap((event) => (event.type === 'item.completed' ? [event.item.id] : []))

describe('a very long Codex session', () => {
  it('is read on from its newest turn, with the same steps a whole read gives', async () => {
    const { source, list, add } = await saved([...turn('one', 3), end('one'), ...turn('two', 2)])
    const first = await source.readOn!(await list())
    expect(first).toMatchObject({ mark: expect.any(String) })
    expect(first.later).toBeUndefined()
    expect(first.events).toEqual(await source.read(await list()))

    await add([
      ...run('two', 'two-2'),
      // Without an id of its own a step is named after its place in the whole file.
      event({ type: 'agent_message', message: 'Two is done' }),
      end('two'),
      ...turn('three', 1),
    ])
    const next = await source.readOn!(await list(), { since: first.mark! })
    expect(next.later).toBe(true)
    expect(next.events).toEqual(only(await source.read(await list()), 'two', 'three'))

    await add([...run('three', 'three-1'), end('three')])
    const last = await source.readOn!(await list(), { since: next.mark! })
    expect(last.events).toEqual(only(await source.read(await list()), 'three'))
  })

  it('gives what comes late for a turn from before the mark to that turn', async () => {
    const { source, list, add } = await saved([
      ...turn('one', 1),
      // It goes on by itself, so no step of it was finished yet.
      ...run('one', 'background', 'still running').slice(0, 2),
      end('one'),
      ...turn('two', 1),
    ])
    const { mark } = await source.readOn!(await list())
    const late = run('one', 'background', 'done').slice(2)
    await add([...late, ...run('two', 'two-1')])
    const next = await source.readOn!(await list(), { since: mark! })
    expect(next).toMatchObject({ later: true, cut: ['one'], known: ['one'] })
    expect(steps(only(next.events, 'one'))).toEqual(['background'])
    const whole = await source.read(await list())
    expect(only(next.events, 'two')).toEqual(only(whole, 'two'))
    // The call itself was an item of its own until then.
    const [call] = next.goneItems!
    const before = await source.readOn!(await list())
    expect(call).toMatch(/^one:item:/)
    expect(steps(before.events)).not.toContain(call)
    // Its start and end are what they were.
    const [begun, ended] = ['turn.started', 'turn.completed'].map((type) =>
      only(whole, 'one').find((event) => event.type === type),
    )
    expect(next.events).toContainEqual(begun)
    expect(next.events).toContainEqual(ended)
  })

  it('names the first copy of a message that was read before Codex had saved the second', async () => {
    const { source, list, add } = await saved([
      ...turn('one', 1),
      ...turn('two', 1),
      // Codex goes on in the turn before.
      record('turn_context', { turn_id: 'one' }),
      event({ type: 'agent_message', message: 'Done' }),
    ])
    const { mark } = await source.readOn!(await list())
    const copyOf = async () => {
      const read = await source.readOn!(await list(), { since: mark! })
      return { read, items: steps(only(read.events, 'one')) }
    }
    const first = await copyOf()
    expect(first.items).toHaveLength(1)
    await add([
      record('response_item', {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Done' }],
      }),
    ])
    const second = await copyOf()
    expect(second.items).toHaveLength(1)
    expect(second.items).not.toEqual(first.items)
    expect(steps(await source.read(await list()))).toEqual(expect.arrayContaining(second.items))
    expect(second.read.goneItems).toEqual(expect.arrayContaining(first.items))
  })

  it('keeps the steps of the newest turn after a late one of a turn run here', async () => {
    const { source, list, add } = await saved([
      ...turn('mine', 1),
      end('mine'),
      ...turn('outside', 1),
    ])
    const localTurnIds = new Set(['mine'])
    const { mark } = await source.readOn!(await list(), { localTurnIds })
    // Saved as calls alone, these steps are the ones a turn run here leaves out.
    await add([...run('mine', 'late').slice(2), ...run('outside', 'after').slice(0, 2)])
    const next = await source.readOn!(await list(), { localTurnIds, since: mark! })
    const whole = await source.read(await list(), { localTurnIds })
    expect(only(next.events, 'outside')).toEqual(only(whole, 'outside'))
    expect(steps(only(next.events, 'outside'))).toHaveLength(3)
  })

  it('names the turns the user took back, also the one the mark stands at', async () => {
    const { source, list, add } = await saved([
      ...turn('one', 1),
      end('one'),
      ...turn('two', 1),
      end('two'),
      ...turn('three', 1),
      end('three'),
    ])
    const { mark } = await source.readOn!(await list())
    await add([event({ type: 'thread_rolled_back', num_turns: 1 }), ...turn('four', 1)])
    const one = await source.readOn!(await list(), { since: mark! })
    expect(one).toMatchObject({ later: true, gone: ['three'] })
    expect(one.events).toEqual(only(await source.read(await list()), 'four'))

    await add([event({ type: 'thread_rolled_back', num_turns: 2 }), ...turn('five', 1)])
    const two = await source.readOn!(await list(), { since: mark! })
    expect(new Set(two.gone)).toEqual(new Set(['two', 'three', 'four']))
    expect(two.events).toEqual(only(await source.read(await list()), 'five'))
  })

  it('names a turn it gave under another name before', async () => {
    // An old Codex named no turns. Its last prompt got no answer, and a newer one goes on.
    const { source, list, add } = await saved([
      say('First'),
      event({ type: 'agent_message', message: 'Answer' }),
      say('Second'),
    ])
    const { mark, events } = await source.readOn!(await list())
    expect(events.map(turnOf)).toContain('long:turn:1')
    await add([start('new'), say('Third'), end('new')])
    const next = await source.readOn!(await list(), { since: mark! })
    expect(next.gone).toEqual(['long:turn:1'])
    expect(next.events).toEqual(only(await source.read(await list()), 'new'))
  })

  it('names a turn that an edited chat left before the record that named it', async () => {
    const { file, source, list, add } = await saved([
      say('Old words'),
      event({ type: 'agent_message', message: 'Old answer' }),
    ])
    const end_byte_offset = (await readFile(file)).length
    await add(run('review', 'look'))
    const first = await source.readOn!(await list())
    expect(steps(only(first.events, 'review'))).toHaveLength(3)

    await writeFile(
      file.replace('T10-00-00-long', 'T10-30-00-long_edited'),
      lines([
        record('session_meta', {
          id: 'long',
          cwd: '/project',
          timestamp: clock,
          history_base: { thread_id: 'long', end_byte_offset },
        }),
        ...turn('other', 1),
      ]),
    )
    const next = await source.readOn!(await list(), { since: first.mark! })
    expect(next).toMatchObject({ later: true, gone: ['review'] })
    expect(next.events).toEqual(await source.read(await list()))
  })

  it('keeps a review that no record starts', async () => {
    const saves = await readFile(
      new URL('./fixtures/review-rollout-codex-0.166.jsonl', import.meta.url),
      'utf8',
    )
    const review = saves
      .split('\n')
      .filter(Boolean)
      .map((line): unknown => JSON.parse(line))
    const { source, list, add } = await saved([...turn('one', 1), end('one')])
    const { mark } = await source.readOn!(await list())
    await add(review)
    for (const since of [mark!, (await source.readOn!(await list(), { since: mark! })).mark!]) {
      const next = await source.readOn!(await list(), { since })
      const whole = await source.read(await list())
      const ids = next.events.flatMap((event) =>
        event.type === 'turn.started' ? [event.turn.id] : [],
      )
      expect(next.later).toBe(true)
      expect(next.events).toEqual(only(whole, ...ids))
      expect(JSON.stringify(next.events)).toContain('enter review mode')
    }
  })

  it('remembers so many turns, and begins again for what is about an older one', async () => {
    const many = Array.from({ length: 400 }, (_, at) => [...turn(`t${at}`, 0), end(`t${at}`)])
    const { source, list, add } = await saved(many.flat())
    const { mark } = await source.readOn!(await list())
    expect(mark!.length).toBeLessThan(100_000)
    // No record starts this turn, and it is told from an old one all the same.
    await add(run('unheard', 'step').slice(2))
    const next = await source.readOn!(await list(), { since: mark! })
    expect(next.later).toBe(true)
    await add(run('t3', 'late').slice(2))
    const late = await source.readOn!(await list(), { since: next.mark! })
    expect(late.later).toBeUndefined()
    expect(late.events).toEqual(await source.read(await list()))
    // Only once: the record stands behind the mark, and is met again by the reads after it.
    await add(run('unheard', 'more'))
    const after = await source.readOn!(await list(), { since: late.mark! })
    expect(after).toMatchObject({ later: true, known: ['t3'] })
    expect(after.mark!.length).toBeLessThan(100_000)

    await add([event({ type: 'thread_rolled_back', num_turns: 380 })])
    const back = await source.readOn!(await list(), { since: after.mark! })
    expect(back.later).toBeUndefined()
    expect(back.events).toEqual(await source.read(await list()))
    await add([event({ type: 'agent_message', message: 'All taken back' })])
    const again = await source.readOn!(await list(), { since: back.mark! })
    expect(again.later).toBe(true)
    await add([...turn('new', 1)])
    const last = await source.readOn!(await list(), { since: again.mark! })
    expect(last.later).toBe(true)
    expect(only(last.events, 'new')).toEqual(only(await source.read(await list()), 'new'))
  })

  it('is read from its beginning when the file is another one now', async () => {
    const { file, source, list } = await saved([...turn('one', 1), end('one'), ...turn('two', 1)])
    const { mark } = await source.readOn!(await list())
    await writeFile(
      file,
      lines([
        record('session_meta', { id: 'long', cwd: '/project', timestamp: clock }),
        ...turn('other', 9),
      ]),
    )
    const next = await source.readOn!(await list(), { since: mark! })
    expect(next.later).toBeUndefined()
    expect(next.events).toEqual(await source.read(await list()))
  })

  it('stops being read when that is called off, or the app closes', async () => {
    const { source, list } = await saved([...turn('one', 200), end('one')])
    const session = await list()
    const ended = new AbortController()
    const read = source.readOn!(session, { signal: ended.signal })
    ended.abort()
    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    const closing = source.readOn!(session)
    source.dispose!()
    await expect(closing).rejects.toMatchObject({ name: 'AbortError' })
    expect((await source.readOn!(session)).events).toEqual(await source.read(session))
  })

  it('is read in parts of whole turns, one after the other', async () => {
    const output = 'x'.repeat(10_000)
    const { source, list } = await saved(
      Array.from({ length: 20 }, (_, at) => [...turn(`t${at}`, 2, output), end(`t${at}`)]).flat(),
      { heldCharacters: 200_000 },
    )
    const whole = await source.read(await list())
    const parts: string[][] = []
    let since: string | undefined
    for (let more = true; more;) {
      const read = await source.readOn!(await list(), since === undefined ? {} : { since })
      const held = read.events.flatMap((event) =>
        event.type === 'turn.started' ? [event.turn.id] : [],
      )
      expect(read.later).toBe(since === undefined ? undefined : true)
      expect(read.cut).toBeUndefined()
      expect(read.events).toEqual(only(whole, ...held))
      expect(held.length).toBeLessThan(8)
      parts.push(held)
      more = read.until !== undefined
      if (more) {
        const following = whole.find(
          (event) => event.type === 'turn.started' && event.turn.id === `t${parts.flat().length}`,
        )
        expect(following).toMatchObject({ turn: { createdAt: read.until } })
      }
      since = read.mark
    }
    expect(parts.length).toBeGreaterThan(3)
    expect(parts.flat()).toEqual(Array.from({ length: 20 }, (_, at) => `t${at}`))
  })

  it('reads a longer turn to its end, so that no part begins with what one before it read', async () => {
    const output = 'x'.repeat(10_000)
    const { source, list } = await saved(
      [
        ...turn('short', 1),
        end('short'),
        ...turn('long', 40, output),
        end('long'),
        ...turn('after', 1),
        end('after'),
      ],
      { heldCharacters: 200_000 },
    )
    const whole = await source.read(await list())
    const first = await source.readOn!(await list())
    expect(first.cut).toBeUndefined()
    expect(first.events).toEqual(only(whole, 'short', 'long'))
    const rest = await source.readOn!(await list(), { since: first.mark! })
    expect(rest.until).toBeUndefined()
    expect(rest.events).toEqual(only(whole, 'after'))
  })

  it('keeps the prompt and the newest steps of a turn that no part can hold', async () => {
    const output = 'x'.repeat(10_000)
    const { source, list } = await saved([...turn('night', 60, output)], { heldCharacters: 12_500 })
    const whole = await source.read(await list())
    const read = await source.readOn!(await list())
    expect(read).toMatchObject({ cut: ['night'], mark: expect.any(String) })
    const [prompt, ...kept] = steps(read.events)
    expect(prompt).toBe(steps(whole)[0])
    expect(kept.length).toBeGreaterThan(2)
    expect(kept.length).toBeLessThan(10)
    expect(kept).toEqual(steps(whole).slice(-kept.length))
    // Its next read goes on at the same turn, and has the same steps by the same names.
    const next = await source.readOn!(await list(), { since: read.mark! })
    expect(next.events).toEqual(read.events)
    // So it is not one that has to be there already: the chat may never have taken it.
    expect(next.known).toBeUndefined()
  })

  it('names the first copy of a message of such a turn too, once Codex saved the second', async () => {
    const { source, list, add } = await saved(
      [
        ...turn('night', 60, 'x'.repeat(10_000)),
        event({ type: 'agent_message', message: 'Half done' }),
      ],
      { heldCharacters: 12_500 },
    )
    const first = await source.readOn!(await list())
    const shown = steps(first.events).at(-1)!
    await add([
      record('response_item', {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Half done' }],
      }),
    ])
    const second = await source.readOn!(await list(), { since: first.mark! })
    expect(second.cut).toEqual(['night'])
    expect(steps(second.events)).not.toContain(shown)
    expect(second.goneItems).toContain(shown)
    // Work it only let go of is not gone.
    const whole = steps(await source.read(await list()))
    expect(whole.filter((step) => second.goneItems!.includes(step))).toEqual([])
  })

  it("takes a reviewer's prompt for no message of the user in such a turn either", async () => {
    const rich = (turn_id: string, item: unknown) =>
      event({ type: 'item_completed', turn_id, item })
    const { source, list } = await saved(
      [
        ...turn('review', 1),
        rich('review', { type: 'EnteredReviewMode', id: 'in' }),
        rich('review', {
          type: 'UserMessage',
          id: 'ask',
          content: [{ type: 'text', text: 'You are the reviewer' }],
        }),
        ...Array.from({ length: 60 }, (_, at) => run('review', `r${at}`, 'x'.repeat(1_000))).flat(),
      ],
      { heldCharacters: 2_500 },
    )
    const read = await source.readOn!(await list())
    expect(read.cut).toEqual(['review'])
    expect(JSON.stringify(read.events)).not.toContain('You are the reviewer')
    expect(JSON.stringify(await source.read(await list()))).not.toContain('You are the reviewer')
  })

  it('tells all that a turn changed when one more change of it comes late', async () => {
    const change = (turn_id: string, id: string, from: string, to: string) =>
      event({
        type: 'item_completed',
        turn_id,
        item: {
          type: 'FileChange',
          id,
          status: 'completed',
          changes: {
            '/project/a.txt': { type: 'update', unified_diff: `@@ -1 +1 @@\n-${from}\n+${to}\n` },
          },
        },
      })
    const { source, list, add } = await saved([
      ...turn('one', 1),
      change('one', 'first', 'a', 'b'),
      end('one'),
      ...turn('two', 1),
      end('two'),
      ...turn('three', 1),
    ])
    const { mark } = await source.readOn!(await list())
    await add([change('one', 'late', 'b', 'c'), change('two', 'only', 'c', 'd')])
    const next = await source.readOn!(await list(), { since: mark! })
    const whole = await source.read(await list())
    const diffs = (events: DomainEvent[]) => events.filter(({ type }) => type === 'diff.updated')
    expect(next).toMatchObject({ later: true, cut: ['one', 'two'] })
    expect(diffs(next.events)).toEqual(diffs(whole))
    expect(diffs(next.events)).toHaveLength(2)

    // A change that takes back the others leaves nothing changed.
    await add([change('one', 'back', 'c', 'a')])
    const last = await source.readOn!(await list(), { since: next.mark! })
    expect(diffs(last.events)).toContainEqual({ type: 'diff.updated', turnId: 'one', diff: '' })
  })

  it('keeps the same changed files of a turn wherever a read began', async () => {
    const change = (turn_id: string, id: string, size: number) =>
      event({
        type: 'item_completed',
        turn_id,
        item: {
          type: 'FileChange',
          id,
          status: 'completed',
          changes: { [`/project/${id}`]: { type: 'add', content: 'x'.repeat(size) } },
        },
      })
    const { source, list, add } = await saved([
      ...turn('one', 0),
      ...Array.from({ length: 33 }, (_, at) => change('one', `big${at}`, 990_000)),
      end('one'),
      ...turn('two', 0),
      change('two', 'small', 400_000),
      end('two'),
      ...turn('three', 0),
    ])
    const first = await source.readOn!(await list())
    const small = () => only(first.events, 'two')
    expect(JSON.stringify(small())).not.toContain('too large to show')
    // The turn that changed that much keeps what one may.
    expect(JSON.stringify(only(first.events, 'one'))).toContain('too large to show')
    await add([event({ type: 'thread_rolled_back', num_turns: 1 }), ...turn('four', 1)])
    const again = await source.readOn!(await list())
    expect(only(again.events, 'two')).toEqual(small())
  })
})

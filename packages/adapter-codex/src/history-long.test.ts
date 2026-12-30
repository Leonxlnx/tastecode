import { appendFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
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

  it('leaves what comes late for a turn from before the mark out of the newest turn', async () => {
    const { source, list, add } = await saved([...turn('one', 1), end('one'), ...turn('two', 1)])
    const { mark } = await source.readOn!(await list())
    await add([...run('one', 'one-late').slice(2), ...run('two', 'two-1')])
    const next = await source.readOn!(await list(), { since: mark! })
    expect(
      next.events.flatMap((event) => (event.type === 'turn.started' ? [event.turn.id] : [])),
    ).toEqual(['two'])
    expect(steps(next.events)).toEqual(steps(only(await source.read(await list()), 'two')))
  })

  it('is read from its beginning when the user took back turns from before the mark', async () => {
    const { source, list, add } = await saved([
      ...turn('one', 1),
      end('one'),
      ...turn('two', 1),
      end('two'),
      ...turn('three', 1),
      end('three'),
    ])
    const { mark } = await source.readOn!(await list())
    await add([event({ type: 'thread_rolled_back', num_turns: 2 }), ...turn('four', 1)])
    const next = await source.readOn!(await list(), { since: mark! })
    expect(next.later).toBeUndefined()
    expect(next.events).toEqual(await source.read(await list()))
    expect(only(next.events, 'one', 'four')).toEqual(next.events)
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

  it('holds no more than its limit: the newest turns, whole', async () => {
    const output = 'x'.repeat(10_000)
    const { source, list } = await saved(
      Array.from({ length: 20 }, (_, at) => [...turn(`t${at}`, 2, output), end(`t${at}`)]).flat(),
      { heldCharacters: 200_000 },
    )
    const whole = await source.read(await list())
    const read = await source.readOn!(await list())
    const held = read.events.flatMap((event) =>
      event.type === 'turn.started' ? [event.turn.id] : [],
    )
    expect(read.later).toBe(true)
    expect(read.cut).toBeUndefined()
    expect(held.length).toBeGreaterThan(2)
    expect(held.length).toBeLessThan(8)
    expect(held.at(-1)).toBe('t19')
    expect(read.events).toEqual(only(whole, ...held))
  })

  it('keeps the prompt and the newest steps of a turn that is longer than the limit', async () => {
    const output = 'x'.repeat(10_000)
    const { source, list } = await saved(
      [...turn('short', 1), end('short'), ...turn('night', 60, output)],
      { heldCharacters: 200_000 },
    )
    const whole = only(await source.read(await list()), 'night')
    const read = await source.readOn!(await list())
    expect(read).toMatchObject({ later: true, cut: ['night'], mark: expect.any(String) })
    const [prompt, ...kept] = steps(read.events)
    expect(prompt).toBe(steps(whole)[0])
    expect(kept.length).toBeGreaterThan(2)
    expect(kept.length).toBeLessThan(10)
    expect(kept).toEqual(steps(whole).slice(-kept.length))
    // Its next read goes on at the same turn, and has the same steps by the same names.
    const next = await source.readOn!(await list(), { since: read.mark! })
    expect(next.events).toEqual(read.events)
  })
})

import type { ChatItem } from '@yolren/contracts'
import { expect, it } from 'vitest'
import { chatMarkdown } from '../../chat/copy-markdown'
import { chatRowsOf } from '../../chat/rows'
import type { DomainEvent, Item } from '../core/dev'
import { ChatMirror, type Entry } from './mirror'

const SETUP = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
const mirror = () => new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })

const item = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): Item => ({
  turnId: 't1',
  status: 'completed',
  createdAt: 1000,
  ...over,
})
const end = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.completed',
  item: item(over),
})
const begin = (over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.started',
  item: item({ status: 'started', ...over }),
})
const log = (events: DomainEvent[]): Entry[] =>
  events.map((event, index) => ({ seq: index + 1, event }))

const CALL = 'mcp__tastecode__remember\n{"text":"No em dashes."}'
const START: DomainEvent[] = [
  {
    type: 'turn.started',
    turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 1000 },
  },
  end({ id: 'u', type: 'message', role: 'user', text: 'From now on, no em dashes.' }),
  end({ id: 'look', type: 'command', command: 'ls', exitCode: 0 }),
]
const LINE = end({
  id: 'memory-1',
  type: 'notice',
  text: 'Remembered for this project: No em dashes.',
  memory: { id: 7, text: 'No em dashes.', projectPath: 'E:/work/app' },
})
const KEPT = end({ id: 'r', type: 'tool_call', text: `${CALL}\n{"kept":{"id":7}}` })
const REST: DomainEvent[] = [
  end({ id: 'say', type: 'message', role: 'assistant', text: 'No em dashes from now on.' }),
  { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 4000 },
]
const rowOf = (items: readonly ChatItem[]) =>
  items.find((one) => one.kind === 'notice' && one.memory !== undefined)

it('shows what was kept as a line of its own, and not the step that kept it', () => {
  const live = mirror()
  live.replay(log(START))
  live.drain()
  live.apply(begin({ id: 'r', type: 'tool_call', text: CALL }), 4)
  // What it does is said in the line over the chat box meanwhile.
  expect(live.history().info.doing).toBe('Remembering: No em dashes.')
  for (const [at, event] of [LINE, KEPT, ...REST].entries()) live.apply(event, 5 + at)
  const past = mirror()
  past.replay(log([...START, LINE, KEPT, ...REST]))
  for (const items of [live.history().items, past.history().items]) {
    expect(rowOf(items)).toEqual({
      id: 'memory-1',
      kind: 'notice',
      text: 'Remembered for this project: No em dashes.',
      memory: { id: 7, text: 'No em dashes.', project: 'E:/work/app' },
    })
    expect(items.filter((one) => one.kind === 'tool').map((one) => one.id)).toEqual(['look'])
  }
})

it('keeps the line in sight when the turn folds into its work', () => {
  const past = mirror()
  past.replay(log([...START, LINE, KEPT, ...REST]))
  const { rows } = chatRowsOf(past.history().items)
  const at = (id: string) => rows.findIndex((row) => row.kind === 'item' && row.item.id === id)
  expect(rows.some((row) => row.kind === 'work')).toBe(true)
  expect(at('memory-1')).toBeGreaterThan(-1)
  expect(chatMarkdown({ title: 'Dashes' } as never, past.history().items)).toContain(
    '> Note: Remembered for this project: No em dashes.',
  )
})

it('takes the words of a sentence for nothing that happened to the chat', () => {
  const past = mirror()
  const text = 'Conversation compacted'
  past.replay(
    log([
      ...START,
      end({ id: 'memory-2', type: 'notice', text, memory: { id: 8, text } }),
      ...REST,
    ]),
  )
  expect(rowOf(past.history().items)).toEqual({
    id: 'memory-2',
    kind: 'notice',
    text,
    memory: { id: 8, text },
  })
})

it('says in plain words why nothing was kept', () => {
  const refused = (id: string, said: string, status: 'failed' | 'completed' = 'failed') =>
    end({ id, type: 'tool_call', status, text: `${CALL}\n${said}` })
  const past = mirror()
  past.replay(
    log([
      ...START,
      refused(
        'a',
        'Not kept: it may hold only what the person typed in this message, word for word and in one piece. Call it again with exactly that part, in their language.',
      ),
      refused(
        'b',
        'Not kept: There is room for 20 in each project. Remove one first. Tell the person.',
        'completed',
      ),
      refused('c', '{"kept":{"id":7},"already":true}', 'completed'),
      ...REST,
    ]),
  )
  const steps = past.history().items.flatMap((one) => (one.kind === 'tool' ? [one] : []))
  expect(steps.slice(1)).toMatchObject([
    { state: 'failed', title: 'Not remembered', detail: 'Only your own words are kept.' },
    {
      state: 'failed',
      title: 'Not remembered',
      detail: 'There is room for 20 in each project. Remove one first.',
    },
    { state: 'done', title: 'Already remembered', detail: 'No em dashes.' },
  ])
  expect(steps.every((one) => !one.output)).toBe(true)
})

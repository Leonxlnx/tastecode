import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '../core/dev'
import { ChatMirror } from './mirror'
import { doingOf } from './words'

const SETUP = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }

const started: DomainEvent = {
  type: 'turn.started',
  turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 1000 },
}
const step = (over: Partial<Item> & Pick<Item, 'id' | 'type'>, running = true): DomainEvent => ({
  type: running ? 'item.started' : 'item.completed',
  item: { turnId: 't1', status: running ? 'started' : 'completed', createdAt: 1000, ...over },
})

const doingAfter = (events: DomainEvent[]) => {
  const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
  for (const [index, event] of events.entries()) chat.apply(event, index + 1)
  return chat.history().info.doing
}

describe('the line over the chat box while a step runs', () => {
  it('names the step under way and what it is on', () => {
    const edit = { id: 'e1', type: 'file_change' as const, path: 'E:/work/app/src/index.html' }
    expect(doingAfter([started, step(edit)])).toBe('Editing index.html')
    const run = { id: 'r1', type: 'command' as const, command: 'npm test' }
    expect(doingAfter([started, step(edit), step(run)])).toBe('Running npm test')
  })

  it('goes back to its word when that step ends, not when an earlier one does', () => {
    const read = { id: 'a', type: 'tool_call' as const, text: 'Read\n{"file_path":"a.ts"}' }
    const grep = { id: 'b', type: 'tool_call' as const, text: 'Grep\n{"pattern":"peek"}' }
    // The search's own words follow the verb (they may name where it searches too).
    expect(doingAfter([started, step(read), step(grep), step(read, false)])).toMatch(
      /^Searching for .*peek/,
    )
    expect(doingAfter([started, step(read), step(read, false)])).toBe('')
  })

  it('reads its words from the row', () => {
    expect(doingOf({ tool: 'other', title: 'Ask user question' })).toBe('Ask user question')
    expect(doingOf({ tool: 'read', title: 'Read', detail: 'C:\\a\\b\\notes.md' })).toBe(
      'Reading notes.md',
    )
  })
})

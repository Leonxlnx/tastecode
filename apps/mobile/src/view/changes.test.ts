import { expect, it } from 'vitest'
import type { Item } from '@harness/contracts'
import { agentList, savedRows } from './changes'

const item: Item = {
  id: 'tool',
  turnId: 'turn',
  type: 'tool_call',
  createdAt: 3,
  status: 'completed',
  subagent: { id: 'native', state: 'running', name: 'Research' },
}

it('keeps older helpers and deduplicates entries from the open transcript', () => {
  const old = {
    itemId: 'old',
    createdAt: 1,
    subagent: { id: 'one', state: 'completed' as const, threadId: 'child' },
  }
  const agents = agentList([old], [item, { ...item, id: 'old' }], false)
  expect(agents.map((a) => [a.id, a.readable])).toEqual([
    ['native', false],
    ['one', true],
  ])
  expect(agentList([], [item], true)[0]).toMatchObject({
    title: 'Research',
    readable: true,
    state: 'running',
  })
})

it('draws a saved answer as a normal transcript row', () => {
  expect(
    savedRows([
      { ...item, type: 'message', subagent: undefined, text: 'All done', role: 'assistant' },
    ]),
  ).toMatchObject([{ kind: 'assistant', text: 'All done' }])
  expect(savedRows([])).toEqual([])
})

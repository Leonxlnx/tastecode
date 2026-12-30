// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { ChatHelper, ChatItem } from '@yolren/contracts'
import { asksOf, endKnown, endOf, groupsOf } from './asked'

it('ends a subagent that was sent on after a rest when it ended, not after the time it worked', () => {
  const helper: ChatHelper = { item: 'a', state: 'done', at: 1_000, ms: 10_000 }
  // An older server says only how long it worked.
  expect(endOf(helper)).toBe(11_000)
  expect(endOf({ ...helper, ended: 611_000 })).toBe(611_000)
})

it('lists a subagent under the message it was started for, whatever row it stands in', () => {
  const said = (id: string, at: number) => ({ id, kind: 'user', at, parts: [{ text: id }] })
  const helper: ChatHelper = { item: 'h1', state: 'done', at: 30, ms: 5 }
  const items = [
    said('first', 10),
    // Its row began as the script that started it, and keeps that one's id.
    { id: 's1', step: 'h1', kind: 'tool', tool: 'agent', title: 'Subagent', state: 'done', helper },
    said('second', 20),
  ] as ChatItem[]
  expect(groupsOf([helper], asksOf(items)).map((group) => group.id)).toEqual(['first'])
})

it('knows when one ended only where somebody said so', () => {
  expect(endKnown({ item: 'a', state: 'stopped', at: 1_000 })).toBe(false)
  expect(endKnown({ item: 'a', state: 'stopped', at: 1_000, ended: 9_000 })).toBe(true)
  expect(endKnown({ item: 'a', state: 'done', at: 1_000, ms: 10 })).toBe(true)
})

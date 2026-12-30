import type { ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { placeOfStep } from './goToStep'
import { rowsOf } from './rows'
import type { ChatRowOf } from './rows'

const step = (id: string, parent?: string) =>
  ({
    id,
    kind: 'tool',
    tool: 'run',
    name: 'shell',
    title: 'Run',
    state: 'done',
    ...(parent ? { parent } : {}),
  }) as ChatItem

describe('where a step of a chat is', () => {
  const { rows } = rowsOf(
    [
      { id: 'u1', kind: 'user', at: 0, parts: [{ text: 'go' }] },
      step('a'),
      step('b'),
      { id: 't1', kind: 'text', text: 'Then.' },
      step('c'),
      step('d', 'c'),
    ],
    false,
  )

  it('is behind its run', () => {
    const place = placeOfStep(rows, 'b')!
    expect(place.step).toBe('b')
    expect(place.folds).toEqual(['steps:a', 'b'])
    expect([...place.order.keys()]).toEqual(['a', 'b', 'c', 'd'])
  })

  it('is behind the turn’s work too, where that is folded', () => {
    const work = { kind: 'work', id: 'work:x', from: rows, turn: 0 } as unknown as ChatRowOf
    expect(placeOfStep([work], 'c')!.folds).toEqual(['work:x', 'steps:c', 'c'])
  })

  it('goes to the helper’s row for a step of a helper', () => {
    expect(placeOfStep(rows, 'd')!.step).toBe('c')
    expect(placeOfStep(rows, 'nowhere')).toBeNull()
  })
})

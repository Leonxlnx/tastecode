import { describe, expect, it } from 'vitest'
import { dropIndex, moved } from './tabs'

/** The order after a drag that leaves `id` with `to` drawn tabs before it. */
const drag = (order: string[], folded: string[], id: string, to: number) => {
  const shown = order.filter((one) => !folded.includes(one))
  const next = dropIndex(order, shown, id, to)
  return next === null ? null : moved(order, order.indexOf(id), next).join('')
}

describe('where a dragged tab goes', () => {
  const all = [...'ABCDEF']

  it('is its place among the others with nothing folded away', () => {
    expect(drag(all, [], 'B', 3)).toBe('ACDBEF')
    expect(drag(all, [], 'E', 0)).toBe('EABCDF')
    expect(drag(all, [], 'B', 1)).toBeNull()
  })

  // A tab in the "more" menu isn't drawn, so the drawn ones were counted one short.
  it('counts past the tabs folded into the menu', () => {
    // D, drawn fourth, dropped after F: E is folded and stays between C and F.
    expect(drag(all, ['E'], 'D', 4)).toBe('ABCEFD')
    // F, drawn last, dropped before C.
    expect(drag(all, ['E'], 'F', 2)).toBe('ABFCDE')
    // B dropped just after C with A folded before both.
    expect(drag(all, ['A'], 'B', 1)).toBe('ACBDEF')
  })

  it('stays when it is still where it was drawn, whatever is folded before it', () => {
    expect(drag(all, ['A', 'B'], 'D', 1)).toBeNull()
  })

  it('goes nowhere when it is no longer there', () => {
    expect(dropIndex(['A'], ['A', 'B'], 'B', 0)).toBeNull()
  })
})

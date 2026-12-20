import { describe, expect, it } from 'vitest'
import { shiftsFor, slotAt, slotsOf } from './slots'

// Four rows: 30 px each, but the third is an open project 90 px tall; 2 px gaps.
const boxes = [
  { top: 0, bottom: 30 },
  { top: 32, bottom: 62 },
  { top: 64, bottom: 154 },
  { top: 156, bottom: 186 },
]

describe('slotAt', () => {
  const held = slotsOf(boxes, 0)

  it('counts the rows whose middle the pointer has passed, without the held one', () => {
    expect(slotAt(held, 10, 12)).toBe(0)
    expect(slotAt(held, 50, 12)).toBe(1)
    expect(slotAt(held, 100, 12)).toBe(1)
    expect(slotAt(held, 120, 12)).toBe(2)
    expect(slotAt(held, 180, 12)).toBe(3)
  })

  it('is nothing above or below all the rows by more than the slack', () => {
    expect(slotAt(held, -13, 12)).toBeNull()
    expect(slotAt(held, -11, 12)).toBe(0)
    expect(slotAt(held, 199, 12)).toBeNull()
  })

  it('measures from the held row, wherever it is', () => {
    const third = slotsOf(boxes, 2)
    expect(third.tops).toEqual([-64, -32, 0, 92])
    expect(slotAt(third, -60, 12)).toBe(0)
    expect(slotAt(third, 45, 12)).toBe(2)
    expect(slotAt(third, 110, 12)).toBe(3)
  })
})

describe('shiftsFor', () => {
  it('slides nothing without a place, or at the held row’s own place', () => {
    expect(shiftsFor(slotsOf(boxes, 1), null)).toEqual([0, 0, 0, 0])
    expect(shiftsFor(slotsOf(boxes, 1), 1)).toEqual([0, 0, 0, 0])
  })

  it('moves the rows between up by the held row and its gap when it goes down', () => {
    expect(shiftsFor(slotsOf(boxes, 0), 2)).toEqual([0, -32, -32, 0])
  })

  it('moves the rows between down when it goes up, by its own height', () => {
    // The tall row (90 + 2) going to the top pushes the two above it down by 92.
    expect(shiftsFor(slotsOf(boxes, 2), 0)).toEqual([92, 92, 0, 0])
  })

  it('uses the gap before it for the last row', () => {
    expect(shiftsFor(slotsOf(boxes, 3), 0)).toEqual([32, 32, 32, 0])
  })
})

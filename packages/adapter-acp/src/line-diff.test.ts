import { describe, expect, it } from 'vitest'
import { changedRegions, type ChangedRegion } from './line-diff.js'

/** The new text, rebuilt from the old one and what the regions say is added. */
function rebuilt(before: string[], after: string[], regions: ChangedRegion[]): string[] {
  let at = 0
  const lines: string[] = []
  for (const { from, removed, to, added } of regions) {
    lines.push(...before.slice(at, from), ...after.slice(to, to + added))
    at = from + removed
  }
  return [...lines, ...before.slice(at)]
}

/** The length of the longest common subsequence, by the plain table. */
function common(before: string[], after: string[]): number {
  let row = after.map(() => 0)
  for (const old of before) {
    const next: number[] = []
    for (const [index, line] of after.entries()) {
      next.push(
        old === line ? (row[index - 1] ?? 0) + 1 : Math.max(row[index] ?? 0, next[index - 1] ?? 0),
      )
    }
    row = next
  }
  return row.at(-1) ?? 0
}

describe('the regions in which two texts differ', () => {
  it('rebuild the new text with as few changed lines as possible', () => {
    // A fixed sequence, so that a failure repeats; few different lines, so that many match twice.
    let seed = 7
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * below)
    }
    const text = () => Array.from({ length: random(14) }, () => 'abcd'[random(4)]!)
    for (let round = 0; round < 2000; round++) {
      const [before, after] = [text(), text()]
      const regions = changedRegions(before, after)
      expect(rebuilt(before, after, regions)).toEqual(after)
      const changed = regions.reduce((sum, { removed, added }) => sum + removed + added, 0)
      expect(changed).toBe(before.length + after.length - 2 * common(before, after))
    }
  })

  it('are one region where too much differs to compare', () => {
    const file = (name: string) => [
      'first',
      ...Array.from({ length: 1500 }, (_, index) => `${name} ${index}`),
      'same',
      name,
      'last',
    ]
    expect(changedRegions(file('old'), file('new'))).toEqual([
      { from: 1, removed: 1502, to: 1, added: 1502 },
    ])
  })
})

import { describe, expect, it } from 'vitest'
import { limitTurnDiff } from './turn-diff-limit.js'

const file = (name: string, lines: number) =>
  `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1,${lines} @@\n${'+diff --git a/x b/x\n'.repeat(lines)}`

describe('limitTurnDiff', () => {
  it('leaves a patch within the limit alone', () => {
    const diff = file('a.ts', 3) + file('b.ts', 3)
    expect(limitTurnDiff(diff, diff.length)).toBe(diff)
  })

  it('leaves out whole files, the largest first', () => {
    const small = file('a.ts', 3)
    const large = file('generated.ts', 50)
    const last = file('b.ts', 5)
    expect(limitTurnDiff(small + large + last, small.length + last.length)).toBe(small + last)
    expect(limitTurnDiff(small + large + last, small.length + last.length - 1)).toBe(small)
    expect(limitTurnDiff(large, 100)).toBe('')
  })
})

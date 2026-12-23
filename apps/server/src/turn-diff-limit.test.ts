import { describe, expect, it } from 'vitest'
import { pathsInPatch } from './restore-scope.js'
import { filesLeftOut, limitTurnDiff, tooLargeToUndo } from './turn-diff-limit.js'

const header = (name: string) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n`
const file = (name: string, lines: number) =>
  `${header(name)}@@ -0,0 +1,${lines} @@\n${'+diff --git a/x b/x\n'.repeat(lines)}`
const named = (name: string, lines: number) => `${header(name)}Lines left out: +${lines} -0\n`

describe('limitTurnDiff', () => {
  it('leaves a patch within the limit alone', () => {
    const diff = file('a.ts', 3) + file('b.ts', 3)
    expect(limitTurnDiff(diff, diff.length)).toBe(diff)
  })

  it('leaves out the lines of whole files, the largest first, and keeps their names', () => {
    const small = file('a.ts', 10)
    const large = file('generated.ts', 50)
    const last = file('b.ts', 15)
    const whole = small + large + last
    const cut = small + named('generated.ts', 50) + last
    expect(limitTurnDiff(whole, cut.length)).toBe(cut)
    const both = small + named('generated.ts', 50) + named('b.ts', 15)
    expect(limitTurnDiff(whole, cut.length - 1)).toBe(both)
    expect(limitTurnDiff(large, 200)).toBe(named('generated.ts', 50))
    expect(pathsInPatch(both)).toEqual(['a.ts', 'generated.ts', 'b.ts'])
    expect(filesLeftOut(whole)).toEqual([])
    expect(filesLeftOut(both)).toEqual(['generated.ts', 'b.ts'])
  })

  it('names a deleted and a renamed file', () => {
    const lines = '-line\n'.repeat(500)
    const gone = `diff --git a/old one.json b/old one.json\ndeleted file mode 100644\nindex 1..0\n--- a/old one.json\n+++ /dev/null\n@@ -1,500 +0,0 @@\n${lines}`
    const moved = `diff --git a/was.json b/now.json\nsimilarity index 50%\nrename from was.json\nrename to now.json\n--- a/was.json\n+++ b/now.json\n@@ -1,500 +0,0 @@\n${lines}`
    const cut = limitTurnDiff(gone + moved, 600)
    expect(filesLeftOut(cut)).toEqual(['old one.json', 'now.json'])
    expect(cut.split('Lines left out: +0 -500\n')).toHaveLength(3)
  })

  it('keeps the limit, and that it was cut, when the names alone are too long', () => {
    const cut = limitTurnDiff(
      Array.from({ length: 50 }, (_, index) => file(`${index}.ts`, 10)).join(''),
      500,
    )
    expect(cut.length).toBeLessThanOrEqual(500)
    expect(filesLeftOut(cut)[0]).toBe('0.ts')
  })

  it('takes a file that holds the same words for what it is', () => {
    const diff = `${header('a.ts')}@@ -0,0 +1 @@\n+Lines left out: +1 -0\n`
    expect(filesLeftOut(diff)).toEqual([])
  })
})

describe('tooLargeToUndo', () => {
  it('names a few of the files', () => {
    const end = 'changed too much to undo here. The files stay as they are.'
    expect(tooLargeToUndo(['a.json'])).toBe(`a.json ${end}`)
    expect(tooLargeToUndo(['a', 'b', 'c', 'd', 'e'])).toBe(`a, b, c and 2 more ${end}`)
    expect(tooLargeToUndo([''])).toBe(`a file ${end}`)
  })
})

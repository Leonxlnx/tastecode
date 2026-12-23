import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { linePatch } from './line-patch.js'

const numbered = (count: number, over: Record<number, string> = {}) =>
  Array.from({ length: count }, (_, at) => `${over[at + 1] ?? `line ${at + 1}`}\n`).join('')

describe('the lines that differ', () => {
  it('says nothing of texts that are the same', () => {
    expect(linePatch('a\nb\n', 'a\nb\n')).toBe('')
  })

  it('shows a changed line with three around it, where it is', () => {
    expect(linePatch(numbered(20), numbered(20, { 10: 'ten' }))).toBe(
      [
        '@@ -7,7 +7,7 @@',
        ' line 7',
        ' line 8',
        ' line 9',
        '-line 10',
        '+ten',
        ' line 11',
        ' line 12',
        ' line 13',
        '',
      ].join('\n'),
    )
  })

  it('parts changes that are far from each other, and joins near ones', () => {
    const heads = (patch: string) => patch.match(/^@@.*$/gm)
    expect(heads(linePatch(numbered(40), numbered(40, { 5: 'x', 30: 'y' })))).toEqual([
      '@@ -2,7 +2,7 @@',
      '@@ -27,7 +27,7 @@',
    ])
    expect(heads(linePatch(numbered(40), numbered(40, { 5: 'x', 12: 'y' })))).toEqual([
      '@@ -2,14 +2,14 @@',
    ])
  })

  it('says where a last line has no newline', () => {
    expect(linePatch('a\nb', 'a\nb\n')).toBe(
      '@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n',
    )
  })

  it('counts from an empty text as Git does', () => {
    expect(linePatch('', 'a\n')).toBe('@@ -0,0 +1,1 @@\n+a\n')
    expect(linePatch('a\n', '')).toBe('@@ -1,1 +0,0 @@\n-a\n')
  })

  it('gives up on finding the shortest way through a text that is new throughout', () => {
    const old = Array.from({ length: 3000 }, (_, at) => `old ${at}\n`).join('')
    const now = Array.from({ length: 3000 }, (_, at) => `new ${at}\n`).join('')
    const patch = linePatch(`same\n${old}`, `same\n${now}`)
    expect(patch.startsWith('@@ -1,3001 +1,3001 @@\n same\n-old 0\n')).toBe(true)
  })
})

describe('what Git makes of it', () => {
  let folder: string
  beforeAll(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'line-patch-'))
  })
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  it('applies to the old text and gives the new one', () => {
    // A small fixed walk of random edits: the same ones on every run.
    let seed = 7
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % below
    }
    const file = path.join(folder, 'text.txt')
    const patchFile = path.join(folder, 'text.patch')
    for (let round = 0; round < 6; round++) {
      const old = Array.from({ length: 60 }, () => `word ${random(12)}`)
      const now = [...old]
      for (let edit = 0; edit < 9; edit++) {
        const at = random(now.length)
        if (random(3) === 0) now.splice(at, 1 + random(3))
        else if (random(2) === 0) now.splice(at, 0, `word ${random(12)}`, `new ${edit}`)
        else now[at] = `changed ${edit}`
      }
      const before = old.join('\n') + (round % 2 ? '' : '\n')
      const after = now.join('\n') + (round % 3 ? '\n' : '')
      writeFileSync(file, before)
      writeFileSync(patchFile, `--- a/text.txt\n+++ b/text.txt\n${linePatch(before, after)}`)
      execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', patchFile], { cwd: folder })
      expect(readFileSync(file, 'utf8')).toBe(after)
    }
  })
})

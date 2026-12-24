import { describe, expect, it } from 'vitest'
import {
  firstWords,
  readLines,
  rowDetail,
  shortDetail,
  shortPaths,
  verbAndObject,
} from './step-text'

describe("a step row's words", () => {
  it('names a file by its name and a command by its first words', () => {
    expect(shortDetail('read', 'apps/ui/src/chat/items.tsx', 'apps/ui/src/chat/items.tsx')).toBe(
      'items.tsx',
    )
    expect(
      shortDetail(
        'run',
        'pnpm --dir E:\\work\\repo exec vitest run --maxWorkers=4 src/chat/items.test.tsx',
      ),
    ).toBe('pnpm --dir E:\\work\\repo exec vitest run…')
    expect(shortDetail('run', 'git status')).toBe('git status')
  })

  it('gives a command the whole row, its paths by their ends once it is long', () => {
    expect(rowDetail('run', 'pnpm --filter ui exec vitest run src/chat/items.test.tsx')).toBe(
      'pnpm --filter ui exec vitest run src/chat/items.test.tsx',
    )
    expect(
      rowDetail(
        'run',
        'pnpm --dir E:\\work\\repo\\apps\\ui exec vitest run --maxWorkers=4 src/features/chat/items.test.tsx',
      ),
    ).toBe('pnpm --dir E:\\work\\…\\ui exec vitest run --maxWorkers=4 src/…/items.test.tsx')
    expect(rowDetail('edit', 'apps/ui/src/a.ts', 'apps/ui/src/a.ts')).toBe('a.ts')
  })

  it('leaves an address and a short path whole', () => {
    expect(shortPaths('curl https://example.com/a/b/c/d.json -o /tmp/d.json')).toBe(
      'curl https://example.com/a/b/c/d.json -o /tmp/d.json',
    )
    expect(shortPaths('cat /home/me/work/notes/today.md')).toBe('cat /home/…/today.md')
  })

  it('cuts a long first word inside it rather than leaving nothing', () => {
    expect(firstWords('x'.repeat(80), 40)).toBe(`${'x'.repeat(40)}…`)
    expect(firstWords('ls -la | sort', 9)).toBe('ls -la…')
  })
})

describe('an opened Read', () => {
  it('takes the numbers apart from the text, tabs inside the text kept', () => {
    expect(readLines('     1\t# Title\n     2\t\n     3\t\tindented')).toEqual([
      { n: '1', text: '# Title' },
      { n: '2', text: '' },
      { n: '3', text: '\tindented' },
    ])
    expect(readLines('  9→const a = 1\n 10→')).toEqual([
      { n: '9', text: 'const a = 1' },
      { n: '10', text: '' },
    ])
  })

  it('leaves text that is no numbered listing as it came', () => {
    expect(readLines('File does not exist.')).toBeUndefined()
    expect(readLines('a\nb\n 3\tc')).toBeUndefined()
  })
})

describe("a row's verb and object", () => {
  it('splits a title that carries its object, and drops a dangling colon', () => {
    expect(verbAndObject('Web search: tide tables in Kiel')).toEqual({
      verb: 'Web search',
      object: 'tide tables in Kiel',
    })
    expect(verbAndObject('Web search:')).toEqual({ verb: 'Web search', object: '' })
    expect(verbAndObject('Web search:', 'tide tables')).toEqual({
      verb: 'Web search',
      object: 'tide tables',
    })
    expect(verbAndObject('Read', 'a.ts')).toEqual({ verb: 'Read', object: 'a.ts' })
    expect(verbAndObject('Run')).toEqual({ verb: 'Run', object: '' })
  })
})

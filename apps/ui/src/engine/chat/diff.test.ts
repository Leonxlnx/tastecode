import { describe, expect, it } from 'vitest'
import { filesOf } from './diff'

const change = (from: string, to: string) =>
  `diff --git ${from} ${to}\nindex 1..2 100644\n--- ${from}\n+++ ${to}\n@@ -1 +1 @@\n-one\n+two\n`

describe('the names of changed files', () => {
  it.each([
    ['"a/Gr\\303\\274\\303\\237e.md"', '"b/Gr\\303\\274\\303\\237e.md"', 'Grüße.md'],
    ['"a/docs/\\346\\227\\245.md"', '"b/docs/\\346\\227\\245.md"', 'docs/日.md'],
    ['"a/tab\\tquote\\"slash\\\\.md"', '"b/tab\\tquote\\"slash\\\\.md"', 'tab\tquote"slash\\.md'],
    ['a/two words.md\t', 'b/two words.md\t', 'two words.md'],
    ['a/Grüße.md', 'b/Grüße.md', 'Grüße.md'],
  ])('%s is read as git wrote it', (from, to, path) => {
    expect(filesOf(change(from, to))).toEqual([{ path, added: 1, removed: 1 }])
  })

  it('names a deleted file by its old name', () => {
    expect(filesOf(change('"a/\\303\\234ber.md"', '/dev/null'))).toEqual([
      { path: 'Über.md', added: 1, removed: 1 },
    ])
  })
})

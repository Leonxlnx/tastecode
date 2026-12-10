// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({ listAllFiles: async () => ({ files: [], truncated: false }) }))

const { score } = await import('./QuickOpen')

const files = ['notes.txt', 'README.md', 'a.txt', 'b.txt', 'src/add.ts', 'docs/readme-old.md']

/** Paths the query finds, best first (as Go to file sorts them). */
const find = (query: string) =>
  files
    .map((path) => score(path, query))
    .filter((one) => !!one)
    .sort((a, b) => b.score - a.score)
    .map((one) => one.path)

describe('Go to file matching', () => {
  it('finds a file by a plain part of its name', () => {
    expect(find('note')).toContain('notes.txt')
    expect(find('notes')).toContain('notes.txt')
    expect(find('readme')).toContain('README.md')
    expect(find('readme')).toContain('docs/readme-old.md')
  })

  it('finds every substring of every name', () => {
    for (const path of files) {
      const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
      for (let start = 0; start < name.length; start++) {
        for (let end = start + 1; end <= name.length; end++) {
          expect(
            score(path, name.slice(start, end)),
            `${name.slice(start, end)} in ${path}`,
          ).not.toBeNull()
        }
      }
    }
  })

  it('still finds what it found before', () => {
    expect(find('n')).toContain('notes.txt')
    expect(find('txt')).toEqual(expect.arrayContaining(['notes.txt', 'a.txt', 'b.txt']))
    expect(find('add')).toContain('src/add.ts')
    expect(find('b')).toContain('b.txt')
  })

  it('puts a name that starts with the query first', () => {
    expect(find('readme')[0]).toBe('README.md')
    expect(find('note')[0]).toBe('notes.txt')
  })

  it('still prefers the start of a word when the rest follows it', () => {
    // "nt": the "t" of "txt" starts a word and nothing comes after it, so it is taken.
    expect(score('notes.txt', 'nt')!.marks).toEqual([0, 6])
  })
})

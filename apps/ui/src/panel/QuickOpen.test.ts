// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const listed = vi.hoisted(() => ({ files: [] as string[] }))
vi.mock('../host', () => ({
  listAllFiles: async () => ({ files: listed.files, truncated: false }),
}))

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel() {}, finish() {} })
proto['scrollIntoView'] ??= () => {}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  listed.files = []
})

const { QuickOpen, score } = await import('./QuickOpen')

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

describe('Go to file with nothing typed', () => {
  it('lists the shallowest files by name, and moving the highlight sorts nothing again', async () => {
    const names = ['b', 'A', 'a', 'é', 'e\u0301', 'z.ts', 'Readme.md']
    listed.files = Array.from({ length: 140 }, (_, i) =>
      [...Array.from({ length: i % 4 }, (_, d) => `dir${(i + d) % 3}`), `${names[i % 7]}${i}`].join(
        '/',
      ),
    )
    const sorted = listed.files
      .toSorted((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
      .slice(0, 50)
    const view = render(
      createElement(QuickOpen, {
        root: '/repo',
        closing: false,
        onPick: () => {},
        onClose: () => {},
      }),
    )
    const rows = () =>
      [...view.container.querySelectorAll('.yl-qo__row')].map((row) => {
        const name = row.querySelector('.yl-qo__name')!.textContent
        const dir = row.querySelector('.yl-qo__dir')?.textContent
        return dir ? `${dir}/${name}` : name
      })
    await waitFor(() => expect(rows()).toHaveLength(50))
    expect(rows()).toEqual(sorted)

    const compare = vi.spyOn(String.prototype, 'localeCompare')
    const field = view.container.querySelector('input')!
    for (let i = 0; i < 3; i++) fireEvent.keyDown(field, { key: 'ArrowDown' })
    expect(view.container.querySelector('[aria-selected="true"]')!.id).toBe('yl-qo-3')
    expect(compare).not.toHaveBeenCalled()
  })
})

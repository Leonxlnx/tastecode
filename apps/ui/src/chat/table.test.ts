import { describe, expect, it } from 'vitest'
import { alignsOf, plainCell, tabbed } from './table'

const aligned = (cells: string[], mark = '---') =>
  alignsOf(
    [mark],
    cells.map((cell) => [cell]),
  )[0]

describe('how a column is set', () => {
  it('sets figures from the right, with their signs, units and gaps', () => {
    expect(aligned(['1', '20', '3,400'])).toBe('end')
    expect(aligned(['12 ms', '≈ 8 ms', '**1.5 s**'])).toBe('end')
    expect(aligned(['+111', '−14', '0'])).toBe('end')
    expect(aligned(['$4.50', '€ 12', '–'])).toBe('end')
    expect(aligned(['98 %', 'n/a', '`3.2%`'])).toBe('end')
    expect(aligned(['1.234,50', '12,5', ''])).toBe('end')
    expect(aligned(['7/10', '2x'])).toBe('end')
  })

  it('leaves words, dates, versions and addresses as they were', () => {
    expect(aligned(['fast', '12'])).toBeUndefined()
    expect(aligned(['2026-12-22'])).toBeUndefined()
    expect(aligned(['1.2.3', '2.0.0'])).toBeUndefined()
    expect(aligned(['127.0.0.1'])).toBeUndefined()
    expect(aligned(['3 files changed'])).toBeUndefined()
    expect(aligned(['', '-'])).toBeUndefined()
    expect(aligned([])).toBeUndefined()
  })

  it('does as the table itself says first', () => {
    expect(aligned(['1', '2'], ':--')).toBeUndefined()
    expect(aligned(['a', 'b'], '--:')).toBe('end')
    expect(aligned(['a', 'b'], ':-:')).toBe('center')
  })
})

describe('a copied table', () => {
  it('keeps its columns, in plain words, short rows filled up', () => {
    expect(
      tabbed(
        ['Step', 'Time'],
        [
          ['**Build** with `vite`', '1.5 s'],
          ['[Docs](https://example.com/a_(b))<br>new'],
          ['a\tb', '2'],
        ],
      ),
    ).toBe('Step\tTime\nBuild with vite\t1.5 s\nDocs new\t\na b\t2')
  })

  it('reads a cell without its marks, and leaves what only looks like one', () => {
    expect(plainCell('*soon* and `a*b*c`')).toBe('soon and a*b*c')
    expect(plainCell('`**kwargs**` of `__init__`')).toBe('**kwargs** of __init__')
    expect(plainCell('2 * 3 * 4')).toBe('2 * 3 * 4')
    expect(plainCell('snake_case_name')).toBe('snake_case_name')
    expect(plainCell('**[~~old~~](x) __brand new__**')).toBe('old brand new')
  })

  it('keeps the stars and lines of patterns and names, as the answer shows them', () => {
    for (const cell of [
      '*.ts, *.tsx',
      'src/**/*.ts, **/*.css',
      '__init__.py, __main__',
      '2*3*4',
      'f(**a), g(**b)',
    ])
      expect(plainCell(cell)).toBe(cell)
    expect(plainCell('a <kbd> alone, <kbd>K</kbd> not; <https://a.example>')).toBe(
      'a <kbd> alone, K not; https://a.example',
    )
  })
})

describe('signs written by name and small HTML in a cell', () => {
  it('are copied as they are shown', () => {
    expect(plainCell('x &amp; y<br>H<sub>2</sub>O &nosuch;')).toBe('x & y H2O &nosuch;')
    expect(plainCell('[app/[slug]/page.tsx](app/[slug]/page.tsx)')).toBe('app/[slug]/page.tsx')
    expect(plainCell('[the plan](<C:/My Files/plan.md>)')).toBe('the plan')
  })
})

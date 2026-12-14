// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Quoted } from './comments'

/** The module as a fresh window loads it: nothing read yet. */
const load = async () => {
  vi.resetModules()
  return import('./comments')
}

const line = (kind: Quoted['kind'], n: number, text: string): Quoted => ({ kind, n, text })

beforeEach(() => localStorage.clear())

describe('a chat’s pending review', () => {
  it('is kept per chat and is there again after a restart', async () => {
    const first = await load()
    first.addComment('c1', 'src/app.ts', [line('add', 12, 'const total = 0')], 'Name it count')
    first.addComment('c2', 'README.md', [line('ctx', 1, '# app')], 'Say what it is')
    expect(first.reviewOf('c1')).toHaveLength(1)
    expect(first.reviewOf(null)).toHaveLength(0)

    const again = await load()
    expect(again.reviewOf('c1')).toMatchObject([
      { file: 'src/app.ts', text: 'Name it count', lines: [{ kind: 'add', n: 12 }] },
    ])
    expect(again.reviewOf('c2')).toMatchObject([{ file: 'README.md', text: 'Say what it is' }])
    expect(again.reviewOf('c3')).toHaveLength(0)
  })

  it('tells the comments on files Changes no longer lists', async () => {
    const review = await load()
    review.addComment('c1', 'a.ts', [line('add', 1, 'x')], 'on a listed file')
    review.addComment('c1', 'gone.ts', [line('add', 2, 'y')], 'on a committed file')
    const all = review.reviewOf('c1')
    expect(review.leftOf(all, ['a.ts']).map((one) => one.text)).toEqual(['on a committed file'])
    expect(review.leftOf(all, ['a.ts', 'gone.ts'])).toEqual([])
    expect(review.leftOf(all, []).map((one) => one.file)).toEqual(['a.ts', 'gone.ts'])
  })

  it('changes and removes comments; a chat with none keeps nothing', async () => {
    const review = await load()
    const a = review.addComment('c1', 'a.ts', [line('add', 1, 'x')], 'one')
    const b = review.addComment('c1', 'a.ts', [line('add', 2, 'y')], 'two')
    review.changeComment('c1', a, 'one, edited')
    expect(review.reviewOf('c1').map((one) => one.text)).toEqual(['one, edited', 'two'])
    review.changeComment('c1', b, '   ')
    expect(review.reviewOf('c1').map((one) => one.id)).toEqual([a])
    review.removeComment('c1', a)
    expect(review.reviewOf('c1')).toHaveLength(0)
    expect(localStorage.getItem('yolren.review')).toBeNull()
    review.addComment('c1', 'a.ts', [line('add', 1, 'x')], 'again')
    review.clearReview('c1')
    expect(localStorage.getItem('yolren.review')).toBeNull()
  })

  it('reads storage it can’t use as no review, and leaves out what isn’t a comment', async () => {
    localStorage.setItem('yolren.review', '{not json')
    expect((await load()).reviewOf('c1')).toHaveLength(0)
    localStorage.setItem(
      'yolren.review',
      JSON.stringify({
        c1: {
          at: 1,
          comments: [
            {
              id: 'ok',
              file: 'a.ts',
              lines: [{ kind: 'add', n: 1, text: 'x' }],
              text: 'Yes',
              at: 1,
            },
            { id: 'no-lines', file: 'a.ts', lines: [], text: 'No', at: 1 },
            {
              id: 'bad-kind',
              file: 'a.ts',
              lines: [{ kind: 'hunk', n: 1, text: '' }],
              text: 'No',
              at: 1,
            },
            {
              id: 'no-text',
              file: 'a.ts',
              lines: [{ kind: 'add', n: 1, text: 'x' }],
              text: ' ',
              at: 1,
            },
          ],
        },
        c2: { at: 1, comments: 'nope' },
      }),
    )
    const review = await load()
    expect(review.reviewOf('c1').map((one) => one.id)).toEqual(['ok'])
    expect(review.reviewOf('c2')).toHaveLength(0)
  })

  it('follows another window’s changes', async () => {
    const review = await load()
    const seen = vi.fn()
    // useReview's subscription, without React.
    review.addComment('c1', 'a.ts', [line('add', 1, 'x')], 'here')
    localStorage.setItem(
      'yolren.review',
      JSON.stringify({
        c1: {
          at: 2,
          comments: [
            {
              id: 'w2',
              file: 'b.ts',
              lines: [{ kind: 'del', n: 4, text: 'y' }],
              text: 'There',
              at: 2,
            },
          ],
        },
      }),
    )
    window.addEventListener('storage', seen)
    window.dispatchEvent(new StorageEvent('storage', { key: 'yolren.review' }))
    expect(seen).toHaveBeenCalled()
    expect(review.reviewOf('c1').map((one) => one.id)).toEqual(['w2'])
  })
})

describe('the message a review sends', () => {
  it('lists each comment with file:line, the lines quoted with their sign, then the words', async () => {
    const { reviewMessage } = await load()
    const text = reviewMessage([
      {
        id: '2',
        file: 'src/b.ts',
        lines: [line('del', 8, 'legacy()')],
        text: 'Keep this call.',
        at: 2,
      },
      {
        id: '1',
        file: 'src/a.ts',
        lines: [line('ctx', 30, 'if (a) {'), line('add', 31, '  run()'), line('ctx', 32, '}')],
        text: '  Why is this needed?\nIt ran before.  ',
        at: 1,
      },
      {
        id: '3',
        file: 'src/a.ts',
        lines: [line('add', 12, 'const total = items.length')],
        text: 'Skip empty items.',
        at: 3,
      },
    ])
    expect(text).toBe(
      [
        'Address my 3 comments on these changes, one by one:',
        '',
        'src/a.ts:12',
        '> + const total = items.length',
        'Skip empty items.',
        '',
        'src/a.ts:30-32',
        '>   if (a) {',
        '> +   run()',
        '>   }',
        'Why is this needed?\nIt ran before.',
        '',
        'src/b.ts:8 (removed)',
        '> - legacy()',
        'Keep this call.',
      ].join('\n'),
    )
  })

  it('numbers a range by the lines still there, and quotes a long range in part', async () => {
    const { reviewMessage, QUOTED } = await load()
    const lines = [line('del', 3, 'old'), line('add', 3, 'new')]
    for (let n = 4; n < 4 + QUOTED + 2; n++) lines.push(line('ctx', n, `line ${n}`))
    const text = reviewMessage([{ id: '1', file: 'a.ts', lines, text: 'Too long', at: 1 }])
    const out = text.split('\n')
    expect(out[0]).toBe('Address my comment on these changes:')
    expect(out[2]).toBe(`a.ts:3-${3 + QUOTED + 2}`)
    expect(out.filter((one) => one.startsWith('> ')).length).toBe(QUOTED + 1)
    expect(out).toContain('> … 4 more lines')
    expect(out.at(-1)).toBe('Too long')
  })

  it('writes each file as seen from the chat’s folder when it’s inside the repository', async () => {
    const { reviewMessage, pathsFrom } = await load()
    const text = reviewMessage(
      [
        { id: '1', file: 'src/a.ts', lines: [line('add', 2, 'x')], text: 'Here', at: 1 },
        { id: '2', file: 'README.md', lines: [line('add', 1, '# app')], text: 'There', at: 2 },
      ],
      pathsFrom('E:/work/app', 'E:\\work\\app\\src'),
    )
    expect(text.split('\n').filter((one) => /:\d/.test(one))).toEqual(['../README.md:1', 'a.ts:2'])
  })
})

describe('paths from the chat’s folder', () => {
  it('drops the folder’s own part and climbs out of it for the rest', async () => {
    const { pathsFrom } = await load()
    const from = pathsFrom('/home/me/app', '/home/me/app/packages/ui/')
    expect(from('packages/ui/src/App.tsx')).toBe('src/App.tsx')
    expect(from('packages/api/main.ts')).toBe('../api/main.ts')
    expect(from('README.md')).toBe('../../README.md')
    // A folder named like the file is no part of the file's path.
    expect(pathsFrom('/r', '/r/a')('a')).toBe('../a')
  })

  it('compares Windows paths without case and with either slash', async () => {
    const { pathsFrom } = await load()
    const from = pathsFrom('E:/work/app', 'e:\\Work\\App\\SRC')
    expect(from('src/cart.ts')).toBe('cart.ts')
    expect(from('docs/a.md')).toBe('../docs/a.md')
  })

  it('leaves paths as they are at the root, outside it, or without both', async () => {
    const { pathsFrom } = await load()
    expect(pathsFrom('/home/me/app', '/home/me/app')('src/a.ts')).toBe('src/a.ts')
    expect(pathsFrom('/home/me/app', '/home/me/application')('src/a.ts')).toBe('src/a.ts')
    expect(pathsFrom('/home/me/app', '/home/me/App/src')('src/a.ts')).toBe('src/a.ts')
    expect(pathsFrom(null, '/home/me/app/src')('src/a.ts')).toBe('src/a.ts')
    expect(pathsFrom('/home/me/app', undefined)('src/a.ts')).toBe('src/a.ts')
  })
})

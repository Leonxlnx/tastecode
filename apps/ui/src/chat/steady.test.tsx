// @vitest-environment happy-dom
import { appendFileSync } from 'node:fs'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { steadyEnd } from './steady'

vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
}))

const { Markdown } = await import('./Markdown')

/** Replies as agents write them. */
const REPLIES = {
  prose: `The **sidebar** jumps because \`useWidth()\` reads the layout *twice*, see [the hook](src/hooks/useWidth.ts) and [React's own notes](https://react.dev/reference/react/useLayoutEffect#measuring-layout-before-the-browser-repaints).

It is **not the \`scroll\` handler**: that one runs 2 * 3 = 6 times, matches \`src/*.ts\` and costs [1] nothing. A path like src/*.ts stays as it is, and so does [a note] in brackets.`,
  lists: `## What I changed

- **Sidebar**: reads its width once
- \`Composer.tsx\`: keeps the caret
  - also after a paste
  - and [an undo](docs/undo.md)
- [x] Tests
- [ ] Release notes

1. Run \`pnpm test\`
2. Open the app

---

> **Note:** the old layout is gone.`,
  table: `Here are the numbers:

| File | Before | After |
|:-----|-------:|------:|
| \`a.ts\` | 12 ms | **3 ms** |
| \`b.ts\` | 40 ms | 9 ms |

Both are faster.`,
  code: `Use this:

\`\`\`ts title="src/a.ts"
const a = [1, 2, 3]
const text = "**not bold**"
\`\`\`

and then:

\`\`\`\`md
\`\`\`sh
pnpm dev
\`\`\`
\`\`\`\`

Done.`,
  ranges: `The interval $[0, 1)$ is half open, so 0 is in it and 1 is not, which is why the loop stops.

Use [the helper (new)](src/range.ts) for a range [0, 10) when you index it with items[3].

Take $\\left[a, b\\right)$ for it, and $f(*args)$ then calls it once for each of them.`,
}

/** Lays a reply out as it arrives, \`size\` characters at a time, and counts how often text that
    was on the page is taken back, and how much of it at most. */
function arrive(reply: string, size: number, live: boolean) {
  const { container, rerender, unmount } = render(<Markdown text="" live={live} />)
  let was = ''
  let pieces = 0
  let takenBack = 0
  let most = 0
  for (let to = size; to < reply.length + size; to += size) {
    rerender(<Markdown text={reply.slice(0, to)} live={live} />)
    // A block's own Copy button stands beside the reply's words, after a table's rows.
    const page = container.querySelector('.yl-md')!.cloneNode(true) as Element
    for (const button of page.querySelectorAll('button')) button.remove()
    const now = page.textContent!.replace(/\s+/g, ' ').trimEnd()
    let same = 0
    while (same < was.length && was[same] === now[same]) same++
    pieces++
    if (same < was.length) takenBack++
    most = Math.max(most, was.length - same)
    was = now
  }
  unmount()
  return { pieces, takenBack, most }
}
afterEach(cleanup)

describe('a reply that is arriving', () => {
  for (const [name, reply] of Object.entries(REPLIES))
    for (const size of [1, 4, 11])
      it(`never takes back what it has laid out: ${name}, ${size} at a time`, () => {
        const now = arrive(reply, size, true)
        const asItCame = arrive(reply, size, false)
        const numbers = process.env['STREAM_NUMBERS']
        if (numbers) appendFileSync(numbers, `${JSON.stringify({ name, size, asItCame, now })}\n`)
        expect(now).toMatchObject({ takenBack: 0, most: 0 })
      })

  it('ends as the whole reply is drawn', () => {
    for (const reply of Object.values(REPLIES)) {
      const page = render(<Markdown text={reply} live />)
      const live = page.container.querySelector('.yl-md')!.innerHTML
      page.rerender(<Markdown text={reply} live={false} />)
      expect(page.container.querySelector('.yl-md')!.innerHTML).toBe(live)
      page.unmount()
    }
  })
})

describe('the last line of what has arrived', () => {
  const cases: [string, string][] = [
    ['It is **bo', 'It is **bo**'],
    ['It is **bold*', 'It is **bold**'],
    ['It is **', 'It is '],
    ['**All of `co', '**All of `co`**'],
    ['**bold *and', '**bold *and***'],
    ['~~gone', '~~gone~~'],
    ['Read `pack', 'Read `pack`'],
    ['See [the ho', 'See '],
    ['See [the hook]', 'See '],
    ['See [the hook](src/a', 'See the hook'],
    ['See [a](app/(auth', 'See a'],
    ['See [app/[slug]/pa', 'See '],
    ['See [app/[slug]/page.tsx](app/[sl', 'See app/[slug]/page.tsx'],
    ['See [the plan](<C:/My Fi', 'See the plan'],
    ['Use [0, 10) with items[3]', 'Use [0, 10) with items'],
    ['See [the `f)` ho', 'See '],
    ['Text\n-', 'Text'],
    ['Text\n- [ ', 'Text'],
    ['Text\n``', 'Text'],
    ['Text\n```ts', 'Text'],
    ['```ts\nconst a\n``', '```ts\nconst a'],
    ['Text\n| a | b', 'Text'],
    ['| a | b |\n|--', ''],
    // A table's row waits until it is whole.
    ['| a | b |\n|--|--|\n| 1 | tw', '| a | b |\n|--|--|'],
    ['| a | b |\n|--|--|\n| 1 |', '| a | b |\n|--|--|'],
    ['| a | b |\n|--|--|\n| 1 | two |', '| a | b |\n|--|--|\n| 1 | two |'],
  ]
  for (const [arrived, shown] of cases)
    it(`${JSON.stringify(arrived)} shows as ${JSON.stringify(shown)}`, () =>
      expect(steadyEnd(arrived)).toBe(shown))

  it('is left as it is when nothing in it is open', () => {
    for (const text of [
      'It is **bold** and `code`.',
      'Runs 2*3 = 6 times, or 2 * 3',
      'Matches src/*.ts and **/*.tsx here',
      'As in [1] and [a note] before',
      'The interval $[0, 1)$ is half open, so 0',
      'Use range [0, 10) when you index',
      'Take $\\left[a, b\\right)$ for',
      'Here $f(*args)$ then',
      'Here \\(f(*args)\\) then',
      '| a | b |\n|---|---|\n| 1 | 2 |',
      '```ts\nconst a = "**b',
      '```ts\nconst a = 1\n```',
      `The \` key ${'and more words '.repeat(30)}`,
    ])
      expect(steadyEnd(text)).toBe(text)
  })
})

describe('stars that stay stars', () => {
  it('get none beside them that nobody wrote while the line arrives', () => {
    const line =
      'Call f(*args, **kwargs) and g(*args, **kwargs), char **argv, **envp, int *p, *q; all *.ts, *.tsx in src/**/*.css, **/*.md and **not `a*b`** more, *so* it is.'
    const stars = (text: string) => text.split('*').length
    for (let to = 1; to <= line.length; to++) {
      const { container, unmount } = render(<Markdown text={line.slice(0, to)} live />)
      expect(stars(container.textContent!), line.slice(0, to)).toBeLessThanOrEqual(
        stars(line.slice(0, to)),
      )
      if (!line.slice(0, to).endsWith('*'))
        expect(container.textContent!.trimEnd(), line.slice(0, to)).not.toMatch(/\*$/)
      unmount()
    }
  })
})

describe('HTML and signs that are arriving', () => {
  it('are never on the page as they are written', () => {
    const reply =
      'Press <kbd>Ctrl</kbd>+<kbd>K</kbd>, H<sub>2</sub>O and R&amp;D, **a&nbsp;<kbd>b</kbd>**, see <https://example.com/rules> now.\n\n<details>\n<summary>The log</summary>\n\nAll well.\n\n</details>\n\nOne<br>two if a < b && c, Array<string> or AT&T.'
    expect(arrive(reply, 1, true).takenBack).toBe(0)
    for (let to = 1; to <= reply.length; to++) {
      const { container, unmount } = render(<Markdown text={reply.slice(0, to)} live />)
      expect(container.textContent!).not.toMatch(/<\/?(?:kbd|su|br|det|htt)|&(?:amp|nb)/)
      unmount()
    }
  })

  it('show as they are when they come to nothing', () => {
    expect(steadyEnd('a <b')).toBe('a ')
    expect(steadyEnd('a <bo')).toBe('a <bo')
    expect(steadyEnd('x &a')).toBe('x ')
    expect(steadyEnd('x &y')).toBe('x &y')
  })
})

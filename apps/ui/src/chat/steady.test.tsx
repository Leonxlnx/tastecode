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
    const now = container.querySelector('.yl-md')!.textContent!.replace(/\s+/g, ' ').trimEnd()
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
    ['Text\n-', 'Text'],
    ['Text\n- [ ', 'Text'],
    ['Text\n``', 'Text'],
    ['Text\n```ts', 'Text'],
    ['```ts\nconst a\n``', '```ts\nconst a'],
    ['Text\n| a | b', 'Text'],
    ['| a | b |\n|--', ''],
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
      '| a | b |\n|---|---|\n| 1',
      '```ts\nconst a = "**b',
      '```ts\nconst a = 1\n```',
      `The \` key ${'and more words '.repeat(30)}`,
    ])
      expect(steadyEnd(text)).toBe(text)
  })
})

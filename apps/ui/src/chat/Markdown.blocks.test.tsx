// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
}))

const { Markdown } = await import('./Markdown')

/** A reply as it is drawn, whole or while it still arrives. */
function drawn(text: string, live = false): HTMLElement {
  const { container } = render(<Markdown text={text} live={live} />)
  return container.querySelector<HTMLElement>('.yl-md')!
}
afterEach(cleanup)
const texts = (page: HTMLElement, selector: string) =>
  [...page.querySelectorAll(selector)].map((el) => el.textContent)
const codes = (page: HTMLElement) =>
  [...page.querySelectorAll('.yl-md__code')].map((el) => el.querySelector('pre')?.textContent)

describe('a code fence', () => {
  const after = '\n\nNow **run** it.\n\n## Then\n\nOpen the page.'
  for (const [info, label] of [
    ['ts title="src/app.ts"', 'TypeScript'],
    ['js {1,3}', 'JavaScript'],
    ['js{1,3}', 'JavaScript'],
    ['12:14:src/app.ts', 'TypeScript'],
    ['rust,ignore', 'Rust'],
  ] as const)
    for (const live of [false, true])
      it(`may say more than its language: ${info}${live ? ', still arriving' : ''}`, () => {
        const page = drawn(`Look:\n\`\`\`${info}\nconst a = **b**\n\`\`\`${after}`, live)
        expect(codes(page)).toEqual(['const a = **b**'])
        expect(texts(page, '.f-code-lang')).toEqual([label])
        expect(texts(page, 'p')).toEqual(['Look:', 'Now run it.', 'Open the page.'])
        expect(texts(page, 'strong')).toEqual(['run'])
        expect(texts(page, 'h3')).toEqual(['Then'])
      })

  it('is closed by a bare one only, also across a blank line', () => {
    const page = drawn('````md\n```ts title="a"\n\nx\n```\n\nmore\n````\n\nDone.')
    expect(codes(page)).toEqual(['```ts title="a"\n\nx\n```\n\nmore'])
    expect(texts(page, 'p')).toEqual(['Done.'])
    const same = drawn('```md\n```ts\n\nx\n```\n\nDone.')
    expect(codes(same)).toEqual(['```ts\n\nx'])
    expect(texts(same, 'p')).toEqual(['Done.'])
  })

  it('is none when its backticks close on the line', () => {
    const page = drawn('```npm test``` runs them.\n\nThen stop.')
    expect(codes(page)).toEqual([])
    expect(texts(page, 'p')).toEqual(['npm test runs them.', 'Then stop.'])
  })
})

describe('a table', () => {
  it('may stand right under a line of text', () => {
    const page = drawn('Results:\n| a | b |\n|---|---|\n| 1 | 2 |')
    expect(texts(page, 'p')).toEqual(['Results:'])
    expect(texts(page, 'th')).toEqual(['a', 'b'])
    expect(texts(page, 'td')).toEqual(['1', '2'])
  })

  it('needs no more than one dash a column', () => {
    const page = drawn('| a | b |\n|:-:|-|\n| 1 | 2 |')
    expect(texts(page, 'th')).toEqual(['a', 'b'])
    expect(texts(page, 'td')).toEqual(['1', '2'])
  })

  it('has a divider with as many cells as its head, else it is text', () => {
    expect(texts(drawn('a | b\n---\n\nmore'), 'th')).toEqual([])
    expect(texts(drawn('Use a | b here\n- one\n- two'), 'li')).toEqual(['one', 'two'])
    expect(texts(drawn('| a | b |\n|---|---|---|'), 'th')).toEqual([])
  })
})

describe('an address with parentheses', () => {
  const links = (text: string) =>
    [...drawn(text).querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])
  const wiki = 'https://en.wikipedia.org/wiki/Foo_(bar)'

  it('is whole in a link and in the text', () => {
    expect(links(`See [Foo](${wiki}) now.`)).toEqual([['Foo', wiki]])
    expect(links(`See ${wiki}.`)).toEqual([[wiki, wiki]])
    expect(drawn('[page.tsx](app/(auth)/page.tsx)').textContent).toBe('page.tsx')
  })

  it('ends before the parenthesis of the sentence around it', () => {
    expect(links('(see https://x.y/a_(b)).')).toEqual([['https://x.y/a_(b)', 'https://x.y/a_(b)']])
    expect(links('(at https://x.y/a).')).toEqual([['https://x.y/a', 'https://x.y/a']])
    expect(drawn('(at https://x.y/a).').textContent).toBe('(at https://x.y/a).')
  })
})

describe('a heading', () => {
  it('keeps a # that is part of its last word', () => {
    expect(texts(drawn('## Why C#'), 'h3')).toEqual(['Why C#'])
    expect(texts(drawn('## Closed ##'), 'h3')).toEqual(['Closed'])
  })
})

describe('emphasis', () => {
  it('is not closed by a mark inside code', () => {
    const page = drawn('**Use `a**b` here** and *match `*.ts` files* only.')
    expect(texts(page, 'strong')).toEqual(['Use a**b here'])
    expect(texts(page, 'em')).toEqual(['match *.ts files'])
    expect(texts(page, 'code')).toEqual(['a**b', '*.ts'])
    expect(texts(drawn('**bold** `one` and `two`'), 'code')).toEqual(['one', 'two'])
    expect(texts(drawn('**a ` tick** and more'), 'strong')).toEqual(['a ` tick'])
  })
})

describe('stars and lines that are no marks', () => {
  for (const words of [
    'Reads *.ts, *.tsx and *.css files.',
    'Matches **/*.css or src/**/*.ts here.',
    'Both (src/**), (lib/**) and packages/*/src/*.ts count.',
    'Runs */5 * * * * and count(*) and sum(*) too.',
    'So 2*3*4 and x**2 + y**2 stay.',
    'Uses __dirname and __filename, __init__ and __tests__/a.',
    'Every *.{js,ts} next to *.json.',
    'Call f(*args, **kwargs) and g(*args, **kwargs) too.',
    'So char **argv, **envp and int *p, *q.',
  ])
    it(`shows them: ${words}`, () => {
      const page = drawn(words)
      expect(texts(page, 'p')).toEqual([words])
      expect(texts(page, 'strong, em')).toEqual([])
    })

  it('still marks words, a path and a dotted name', () => {
    const page = drawn(
      '**.env** and **/api/users** are **new**, *this* and __that one__ and _those_ not. **API**-Key.',
    )
    expect(texts(page, 'strong')).toEqual(['.env', '/api/users', 'new', 'that one', 'API'])
    expect(texts(page, 'em')).toEqual(['this', 'those'])
  })

  it('marks the words after a pair of stars that was none', () => {
    const page = drawn('Pass *args and **kwargs to it, *not* **options**. **Note: **this.')
    expect(texts(page, 'p')).toEqual(['Pass *args and **kwargs to it, not options. Note: this.'])
    expect(texts(page, 'strong')).toEqual(['options', 'Note: '])
    expect(texts(page, 'em')).toEqual(['not'])
  })

  it('marks both ways at once, and one in the other', () => {
    const page = drawn('***Very important***, **bold *it***, *it **bold*** and 中文**重点**内容。')
    expect(texts(page, 'p')).toEqual(['Very important, bold it, it bold and 中文重点内容。'])
    expect(texts(page, 'strong')).toEqual(['Very important', 'bold it', 'bold', '重点'])
    expect(texts(page, 'em')).toEqual(['Very important', 'it', 'it bold'])
  })

  it('takes a glob before words in italics for what it is', () => {
    const page = drawn('All *.ts files and *only* those, **/*.md and **not** more.')
    expect(texts(page, 'p')).toEqual(['All *.ts files and only those, **/*.md and not more.'])
    expect(texts(page, 'em')).toEqual(['only'])
    expect(texts(page, 'strong')).toEqual(['not'])
  })
})

describe('a link', () => {
  const links = (page: HTMLElement) =>
    [...page.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])

  it('may stand between angle brackets, alone or as an address with spaces', () => {
    const page = drawn(
      'See <https://example.com/a>, [the page](<https://example.com/My File.html>) and [this](<C:/My Files/plan v2.md>).',
    )
    expect(texts(page, 'p')).toEqual(['See https://example.com/a, the page and this.'])
    expect(links(page)).toEqual([
      ['https://example.com/a', 'https://example.com/a'],
      ['the page', 'https://example.com/My%20File.html'],
    ])
  })

  it('may have brackets in its words', () => {
    const page = drawn(
      'Edit [app/[slug]/page.tsx](app/[slug]/page.tsx) or [a [b](https://b.example).',
    )
    expect(texts(page, 'p')).toEqual(['Edit app/[slug]/page.tsx or [a b.'])
    expect(links(page)).toEqual([['b', 'https://b.example']])
  })

  it('is one link where its words are an address or a badge', () => {
    const page = drawn(
      '[https://a.example](https://a.example), [](https://b.example), [![Build](https://c.example/x.svg)](https://c.example) and [https://d.example](docs/d.md).',
    )
    expect(page.querySelector('a a')).toBeNull()
    expect(links(page)).toEqual([
      ['https://a.example', 'https://a.example'],
      ['https://b.example', 'https://b.example'],
      ['Build', 'https://c.example'],
      ['https://d.example', 'https://d.example'],
    ])
  })

  it('names a picture among words, without its exclamation mark', () => {
    const page = drawn('From the web ![a chart](https://example.com/a.png) here, ![](out/b.png).')
    expect(texts(page, 'p')).toEqual(['From the web a chart here, out/b.png.'])
    expect(links(page)).toEqual([['a chart', 'https://example.com/a.png']])
  })
})

describe('HTML in an answer', () => {
  it('breaks a line in a cell, shows keys and small letters, and signs by their names', () => {
    const page = drawn(
      '| a | b |\n|---|---|\n| one<br>two<br/>three | x &amp; y |\n\n<kbd>Ctrl</kbd>+<kbd>K</kbd>, H<sub>2</sub>O, m<sup>2</sup>, a&nbsp;b &lt;div&gt; &#39;q&#39; &nosuch; `&amp;`',
    )
    expect(page.querySelectorAll('td br')).toHaveLength(2)
    expect(texts(page, 'td')).toEqual(['onetwothree', 'x & y'])
    expect(texts(page, 'kbd')).toEqual(['Ctrl', 'K'])
    expect(texts(page, 'sub, sup')).toEqual(['2', '2'])
    expect(texts(page, 'p')).toEqual(["Ctrl+K, H2O, m2, a\u00a0b <div> 'q' &nosuch; &amp;"])
  })

  it('stays as written where it is anything else', () => {
    const words = 'Put <div class="a"> and <Button /> around it, <script>alert(1)</script>.'
    const page = drawn(words)
    expect(texts(page, 'p')).toEqual([words])
    expect(page.querySelector('div, button, script')).toBeNull()
  })

  it('shows a folding part open, under its name', () => {
    const page = drawn(
      'Before\n<details>\n<summary>The log</summary>\n\nAll **well**.\n\n</details>\n\nAfter',
    )
    expect(texts(page, 'p')).toEqual(['Before', 'The log', 'All well.', 'After'])
    expect(texts(page, 'strong')).toEqual(['The log', 'well'])
  })
})

describe('steps that are all numbered one', () => {
  const starts = (page: HTMLElement) =>
    [...page.querySelectorAll('ol')].map((list) => list.getAttribute('start') ?? '1')

  it('are counted on across blank lines, others keep their number', () => {
    expect(starts(drawn('1. a\n\n1. b\n\n1. c'))).toEqual(['1', '2', '3'])
    expect(starts(drawn('1. a\n2. b\n\n1. c'))).toEqual(['1', '3'])
    expect(starts(drawn('1. a\n\n2. b\n\n4. c'))).toEqual(['1', '2', '4'])
    expect(starts(drawn('1. a\n\nThen:\n\n1. b'))).toEqual(['1', '1'])
  })
})

describe('words that read from the right', () => {
  const ways = (page: HTMLElement) =>
    [...page.querySelectorAll('p, ol, ul, li, h3, blockquote, .yl-md__sheet')]
      .filter((el) => el.hasAttribute('dir'))
      .map((el) => `${el.tagName.toLowerCase()} ${el.getAttribute('dir')}`)

  it('are laid out that way, each block by its first letter outside of code', () => {
    const page = drawn(
      '`config.ts` نظرت في الملف.\n\nEnglish with שלום in it.\n\n1. القيمة\n2. English\n\n## عنوان\n\n> اقتباس\n\n| الاسم | b |\n|---|---|\n| a | 1 |',
    )
    expect(ways(page)).toEqual(['p rtl', 'ol rtl', 'p ltr', 'h3 rtl', 'blockquote rtl', 'div rtl'])
  })

  it('leave every other answer as it was', () => {
    expect(ways(drawn('Text\n\n- a\n\n> b\n\n| a |\n|---|\n| 1 |'))).toEqual([])
  })
})

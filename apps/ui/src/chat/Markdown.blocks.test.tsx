// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
}))

const { Markdown } = await import('./Markdown')

/** A reply as it is drawn, whole or while it still arrives. */
function drawn(text: string, live = false): HTMLElement {
  const page = document.createElement('div')
  page.innerHTML = renderToStaticMarkup(<Markdown text={text} live={live} />)
  return page.querySelector<HTMLElement>('.yl-md')!
}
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

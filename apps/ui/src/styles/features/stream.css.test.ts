import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// happy-dom lays nothing out, so this reads the rule itself. In a packaged build a table arriving
// row by row broke a short column's words ("change" / "d") when a longer row landed, and every row
// above grew a line taller in that frame.
const sheet = (...at: string[]) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ...at), 'utf8')
const css = sheet('..', 'chat.css')

describe('a table, wherever Markdown is drawn', () => {
  it('keeps the words of its cells whole', () => {
    const rule = css.match(/\n\.yl-md :is\(th, td\)\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/overflow-wrap:\s*break-word/)
  })
})

// A bare `::highlight()` is worked out for every element of the page as it is styled: with six of
// them the rows a long chat draws as it is scrolled took nearly twice as long. On the element
// that holds the text, what is inside takes it over for nothing.
describe('the inks painted over text (Find, an answer that arrives)', () => {
  it('stand on what holds the text, not on every element', () => {
    const on = (text: string) =>
      [...text.matchAll(/(\S*)::highlight\(([\w-]+)\)/g)].map(([, host, name]) => [name, host])
    expect(on(css)).toEqual([
      ['yl-find', '.yl-thread__col'],
      ['yl-find-now', '.yl-thread__col'],
    ])
    expect(on(sheet('stream.css').replace(/\/\*[^]*?\*\//g, ''))).toEqual([
      ['yl-veil', '.yl-say'],
      ['yl-fresh-1', '.yl-say'],
      ['yl-fresh-2', '.yl-say'],
      ['yl-fresh-3', '.yl-say'],
    ])
  })
})

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// happy-dom lays nothing out and runs no container queries, so this reads the rules themselves:
// Settings › Appearance's rows put their choices on a line of their own, wrapping, where the row is
// too narrow for them beside the label (Colour stuck 68 px out of its card at a 1003 px window).
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'backdrop.css'),
  'utf8',
)
const rule = (selector: string, within = css) =>
  within.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

describe('the background behind a chat', () => {
  it('has no band of the plain page over it at the top edge, where the words fade by themselves', () => {
    expect(rule('\\.yl-backdrop-chat ~ \\.yl-thread \\.yl-edge::after')).toMatch(/display:\s*none/)
    const chat = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '../chat.css'),
      'utf8',
    )
    expect(rule('\\n\\.yl-thread__scroll', chat)).toMatch(
      /mask-image:\s*linear-gradient\(\s*to bottom,\s*transparent 0,/,
    )
  })
})

describe('Settings › Appearance rows on a narrow card', () => {
  const narrow = css.match(/@container \(width < (\d+)px\)\s*\{([\s\S]*?)\n\}/)

  it('measure their own width and may wrap', () => {
    expect(rule('\\.yl-bg__row')).toMatch(/container-type:\s*inline-size/)
    expect(rule('\\.yl-bg__row')).toMatch(/flex-wrap:\s*wrap/)
  })

  it('give the choices a whole line, wrapping, below a width that fits Colour beside its label', () => {
    expect(Number(narrow?.[1])).toBeGreaterThanOrEqual(500)
    const body = narrow?.[2] ?? ''
    expect(rule('\\.yl-bg__row > \\.yl-seg', body)).toMatch(/flex:\s*1 0 100%/)
    expect(rule('\\.yl-bg__row > \\.yl-seg', body)).toMatch(/flex-wrap:\s*wrap/)
  })

  it('draw the chosen tab itself there, since the sliding pill only moves sideways', () => {
    const body = narrow?.[2] ?? ''
    expect(rule('\\.yl-bg__row > \\.yl-seg > \\.yl-seg__pill', body)).toMatch(/display:\s*none/)
    expect(
      rule("\\.yl-bg__row > \\.yl-seg > \\.yl-seg__tab\\[aria-checked='true'\\]", body),
    ).toMatch(/background:\s*var\(--yl-paper\)/)
  })
})

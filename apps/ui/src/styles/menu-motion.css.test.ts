import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const styles = path.dirname(fileURLToPath(import.meta.url))
const css = readFileSync(path.join(styles, 'desktop.css'), 'utf8')
const frames = (name: string) => {
  const from = css.indexOf(`@keyframes ${name} {`)
  expect(from, name).toBeGreaterThan(-1)
  return css.slice(from, css.indexOf('\n}\n', from))
}
const moved = (name: string) =>
  [...frames(name).matchAll(/^ {4}([\w-]+)\s*:/gm)].map((found) => found[1])

describe('how a menu opens and closes', () => {
  // Those two the graphics side draws without the page. Anything else is drawn anew on every
  // frame, by a page that is busy putting the menu's rows in: it came in steps.
  it.each(['yl-dd-in', 'yl-dd-show', 'yl-dd-out'])('%s only scales and fades', (name) => {
    expect(moved(name).length).toBeGreaterThan(0)
    expect(moved(name).filter((one) => one !== 'scale' && one !== 'opacity')).toEqual([])
  })

  // It ends at whatever the sheet has: the one warm.ts shows once, all but clear, stays so.
  it.each(['yl-dd-in', 'yl-dd-show'])('%s only says where it starts', (name) => {
    expect(frames(name)).toContain('from {')
    expect(frames(name)).not.toMatch(/\bto \{|\d%/)
  })

  it('is one motion: nothing asks for keyframes that are not there', () => {
    const files = readdirSync(styles, { recursive: true, encoding: 'utf8' })
    const asked = files
      .filter((file) => file.endsWith('.css'))
      .flatMap((file) => [
        ...readFileSync(path.join(styles, file), 'utf8').matchAll(/yl-dd-[\w-]+/g),
      ])
      .map((found) => found[0])
    expect([...new Set(asked)].sort()).toEqual(['yl-dd-in', 'yl-dd-out', 'yl-dd-show'])
  })
})

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Nothing is laid out here, so this reads the rules; the layout was measured in a real browser.
const read = (name: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), name), 'utf8')
const css = read('chat.css')

describe('the rows of a turn under way', () => {
  it('stand on the same two columns, "Earlier work" with them', () => {
    // Only the line of a turn that is over ("Worked for") hangs its chevron into the margin, by
    // the whole column of the marks: its words then stand where "Stopped early" and the text do.
    const hung = [...css.matchAll(/\n([^\n{}]+) \{\s*margin-left:\s*-24px;/g)].map(
      (rule) => rule[1],
    )
    expect(hung).toEqual(['.yl-work[data-state] > .yl-work__head:not(:disabled)'])
    const earlier = read('../chat/Earlier.tsx')
    expect(earlier).toContain('<div className="yl-work" data-open={opened || undefined}>')
    expect(earlier).not.toContain('data-state')
  })

  it('have what the line does now, its time and its steps on one base line', () => {
    // On lines of different heights one of them stood a pixel lower.
    const line = /\n\.yl-now \{([^}]*)\}/.exec(css)?.[1] ?? ''
    const doing = /\n\.yl-now__doing \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(line).toMatch(/font: 400 13px \/ 18px /)
    expect(doing).toMatch(/line-height: 18px;/)
  })
})

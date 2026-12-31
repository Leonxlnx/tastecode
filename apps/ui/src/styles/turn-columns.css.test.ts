import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Nothing is laid out here, so this reads the rules; the layout was measured in a real browser.
const read = (name: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), name), 'utf8')
const css = read('chat.css')

describe('the rows of a turn under way', () => {
  it('have all their words on the one edge of the column', () => {
    const story = read('features/turn-story.css')
    // Only the line that says what happens now has a mark, hung into the margin by all of its
    // column: 16 px of mark and 8 px of gap.
    const hung = [...`${css}${story}`.matchAll(/\n([^\n{}]+) \{\s*margin-left:\s*-24px;/g)]
    expect(hung.map((rule) => rule[1])).toEqual(['.yl-thread__now > .yl-now'])
    // What it is hung out by, it has again on the other side.
    expect(story).toMatch(/margin-left: -24px;\s*max-width: calc\(100% \+ 24px\);/)
    expect(/\n\.yl-now \{([^}]*)\}/.exec(css)?.[1]).toMatch(/gap: 8px;/)
    expect(/\n\.yl-now__mark \{([^}]*)\}/.exec(css)?.[1]).toMatch(/width: 16px;/)
    // What opens under a line starts under its words, and a row's own words 8 px in, which the
    // box of the steps takes back.
    expect(/\n\.yl-steps \{([^}]*)\}/.exec(css)?.[1]).toContain('margin: -2px -8px;')
    for (const part of ['.yl-tl__out', '.yl-tl__full', '.yl-tl__says', '.yl-tl__thought'])
      expect(css.split(`\n${part} {`)[1]?.split('}')[0], part).toContain('var(--yl-tl-in, 8px)')
  })

  it('stand on the edge of the text in the panel, too', () => {
    // Taken back once, by the box around the steps there or by their own.
    const panel = read('panel.css')
    const story = read('features/turn-story.css')
    expect(/\n\.yl-side__steps,\s*\.yl-side__card \{([^}]*)\}/.exec(panel)?.[1]).toContain(
      'margin: 0 -8px;',
    )
    expect(/\n\.yl-side__steps > \.yl-steps \{([^}]*)\}/.exec(story)?.[1]).toContain(
      'margin-inline: 0;',
    )
  })

  it('stand closer together under the line of their stretch than the lines around them', () => {
    const story = read('features/turn-story.css')
    const own = /\[data-within\][^{}]*:not\(\[data-mark\]\)[^{}]*\.yl-tl__row \{\s*height: (\d+)px;/
    const all = /\n\.yl-tl__row \{[^}]*?height: (\d+)px;/
    expect(Number(own.exec(story)?.[1])).toBeLessThan(Number(all.exec(css)?.[1]))
  })

  it('have what broke the turn under the card of its files, column under column', () => {
    const rule = (name: string) => css.split(`\n${name} {`)[1]?.split('}')[0] ?? ''
    const failed = rule(".yl-turn[data-state='failed']")
    const px = (body: string, what: RegExp) => Number(what.exec(body)?.[1])
    // The card has 4 px around its first line, whose mark is 14 px wide; this line's is 12 px.
    const [side, gap] = [
      4 + px(rule('.yl-files__head'), /padding: 0 (\d+)px;/),
      px(rule('.yl-files__head'), /gap: (\d+)px;/),
    ]
    expect(px(failed, /padding: \d+px \d+px \d+px (\d+)px;/)).toBe(side + 1)
    expect(px(failed, /gap: (\d+)px;/)).toBe(gap + 1)
    expect(failed).toContain('border-radius: var(--yl-r-panel) / min(var(--yl-r-panel), 49%);')
  })

  it('have what the line does now, and its time on one base line', () => {
    // On lines of different heights one of them stood a pixel lower.
    const line = /\n\.yl-now \{([^}]*)\}/.exec(css)?.[1] ?? ''
    const doing = /\n\.yl-now__doing \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(line).toMatch(/font: 400 13px \/ 18px /)
    expect(doing).toMatch(/line-height: 18px;/)
  })

  it('have a step, how it ended and its time on one base line', () => {
    // The words stand at the top of a box of 20 px, in 13 px. What follows them is smaller: only
    // in the same box and on a line of the same size does it stand on the same base line.
    const words = /\n\.yl-tl__words \{([^}]*)\}/.exec(css)?.[1] ?? ''
    const after = '.yl-tl__row > :is(.yl-tl__note, .yl-tl__time)'
    const rule = (name: string) => css.split(`\n${name} {`)[1]?.split('}')[0] ?? ''
    expect(words).toContain('height: 20px;')
    expect(rule(after)).toContain('height: 20px;')
    expect(rule(`${after}::before`)).toContain('font-size: 13px;')
  })

  it("have a subagent's name, work and time on that base line too", () => {
    const own = read('features/subagents.css')
    const rule = (name: string) => own.split(`\n${name} {`)[1]?.split('}')[0] ?? ''
    expect(rule('.f-subagents-meta')).toContain('align-items: baseline;')
    expect(rule('.f-subagents-meta')).toContain('height: 20px;')
    expect(rule('.f-subagents-meta::before')).toMatch(/font-size: 13px;\s*$/)
  })
})

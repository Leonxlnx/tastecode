import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const css = readFileSync(path.join(here, 'features', 'settings-sheet.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)
/** The declarations of the first rule whose selector ends like this. */
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`)
  expect(at, selector).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

// Looked at in a browser at two and three times the size (a tester's pictures, 29 December): what must
// stay so that no seam crosses a lit row and no two states of a form look alike.
describe('the light of a row in Settings', () => {
  const light = css.slice(css.indexOf('@property --f-set-lit'), css.indexOf('.f-set__sign,'))

  it('comes in the same moment as the seams at its edges go', () => {
    expect(light).toMatch(/transition: --f-set-lit 120ms ease;/)
    expect(light).toMatch(/&::before \{[^}]*opacity: var\(--f-set-lit\);/)
    expect(rule('.f-set__body [data-big]::after')).toContain('opacity: calc(1 - var(--f-set-lit))')
    expect(light).toMatch(
      /box-shadow:\s*0 -1px var\(--f-set-cover\),\s*0 1px var\(--f-set-cover\);/,
    )
    // The menus' light grows as it comes; here it would jump back as it goes.
    expect(light).toMatch(/&::before \{[^}]*scale: none;/)
  })

  it('can cover the next row’s seam: no row is a layer of its own', () => {
    expect(rule('.f-set__body .yl-set__sheet')).toContain('isolation: isolate')
    expect(css).not.toMatch(/\.f-set__go\s*\) \{[^}]*isolation: isolate/)
    expect(rule('.f-set__agents > .f-set-agent')).not.toContain('isolation')
  })

  it('stands clear of its neighbours, with its box’s corners at the box’s ends', () => {
    expect(light).toMatch(/&::before \{[^}]*inset: 1px;/)
    expect(light).toMatch(/:first-child[^{]*\{\s*--f-set-top: var\(--f-set-corner\)/)
    expect(light).toMatch(/:last-child[^{]*\{\s*--f-set-low: var\(--f-set-corner\)/)
  })
})

describe('a row beside the one that is chosen', () => {
  const sheet = (file: string) =>
    readFileSync(path.join(here, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const of = (text: string, selector: string) =>
    text.split(`\n${selector} {`)[1]?.split('\n}')[0] ?? ''

  it('stands clear of it in Settings, both with the same corners in every state', () => {
    expect(of(sheet('features/settings-sheet.css'), '.f-set__group')).toMatch(/gap: 4px;/)
    expect(of(sheet('features/settings-sheet.css'), '.f-set__tabs')).toMatch(/gap: 4px;/)
    // What lights up is one and the same box, chosen or under the pointer: no rule gives it other corners.
    const states = [...css.matchAll(/\.f-set__page[^{},]*::before[^{]*\{([^}]*)\}/g)]
    expect(states.length).toBeGreaterThan(1)
    expect(states.filter(([, body]) => body!.includes('border-radius'))).toHaveLength(1)
  })

  it('stands clear of it in the lists of the panel, whose rows touch', () => {
    const panel = sheet('panel.css')
    expect(panel).toMatch(
      /\.yl-tree__row,\s*\.yl-hist \{\s*border-block: 1px solid transparent;\s*background-clip: padding-box;/,
    )
    // The short form would lay the ground under the edge again.
    for (const chosen of ['.yl-tree__row[data-current]', '.yl-hist[data-current]'])
      expect(of(panel, chosen)).toMatch(/background-color:/)
  })

  it('is as large as it in the sidebar', () => {
    expect(of(sheet('desktop.css'), '.nd .nd-nav__item')).toMatch(/border-width: 0;/)
  })
})

it('lets a command in the words of a row be copied, as the one that installs GitHub’s tool', () => {
  const all = readFileSync(path.join(here, 'desktop.css'), 'utf8')
  expect(all).toMatch(/\.yl-set__about > code:not\(\[class\]\) \{[^}]*user-select: text;/)
})

// "Not everything could be cleared" stood at the very edge of its card (30 December): the rule for a
// line in a fold asked for one parent that is both the card and the fold, which nothing can be.
describe('a line that says why something failed, in a card', () => {
  const inCard = '.f-set__body :is(.yl-set__sheet, .yl-set__sheet > .yl-room > .yl-acc__inner) >'

  it('stands in from the edge, also in the fold it comes in', () => {
    expect(rule(`${inCard} .yl-set__note`)).toContain('padding: 4px var(--f-set-pad) 10px')
    expect(rule('> :is(.f-dev-issue, .f-agentset-found__error)')).toContain(
      'var(--f-set-pad) + var(--f-set-lead)',
    )
  })

  it('has no rule that asks a child for two different parents', () => {
    const never = readdirSync(here, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.css'))
      .flatMap((name) => {
        const all = readFileSync(path.join(here, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
        return [...all.matchAll(/>\s*:(?:is|where)\(((?:[^()]|\([^()]*\))*)\)/g)]
          .filter((one) => /\s>\s/.test(one[1]!))
          .map((one) => `${name}: ${one[0]}`)
      })
    expect(never).toEqual([])
  })
})

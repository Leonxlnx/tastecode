import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the looks were measured in a browser.
const read = (name: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), name), 'utf8')
const rules = [
  ...read('glass.css')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/([^{}]+)\{([^{}]*)\}/g),
]
  .map(([, name, body]) => ({
    name: name!.replace(/\s+/g, ' ').trim(),
    body: body!,
  }))
  .filter(({ name }) => !name.startsWith('@property'))
/** In a chat, whether there is glass or not. */
const said = rules.find(({ body }) => body.trim() === '--gl-picture: 0;')

describe('the window as glass', () => {
  it('is never see-through in full screen or under a picture that is everywhere', () => {
    expect(rules.length).toBeGreaterThan(5)
    for (const { name } of rules.filter((rule) => rule !== said))
      for (const one of name.split(/,\s*(?=html)/)) {
        expect(one).toMatch(/^html[^ ]*\[data-glass(='')?\]/)
        expect(one).toMatch(/:not\(\[data-fullscreen\]/)
        expect(one).toMatch(/\[data-backdrop='(app'\]\)|start'\])/)
      }
  })

  it('has its ground from the first paint, before the page is there', () => {
    const empty = rules.find(({ name }) => name.endsWith('body:has(> #root:empty)'))
    expect(empty?.body).toContain('background: var(--gl-ground);')
  })

  it('makes the quiet words and every button on the frame stronger, as over a picture', () => {
    const on = '> :is(.nd-rail, .nd-views, .nd-top__icon, .yl-wc)'
    const strong = rules.find(({ body }) => body.includes('--nd-text-3: var(--gl-faint);'))
    expect(strong?.name).toContain(on)
    expect(read('backdrop.css').split(on)).toHaveLength(3)
  })

  it('writes the time as strong as the name on every lit row', () => {
    const lit = rules.find(({ name }) =>
      name.endsWith('.yl-crow:is(:hover, [data-current], [data-chosen])'),
    )
    expect(lit?.body).toContain('--nd-text-3: var(--nd-text);')
  })

  it('lets the picture of New chat go with the grounds of a chat, never ahead of them', () => {
    const ground = /transition: background-color (\d+ms) ease;/
    const page = rules.find(({ name, body }) => name.endsWith(' .nd') && ground.test(body))
    const picture = rules.find(({ name }) => name.endsWith(' .yl-backdrop'))
    // An opacity in the list would be played by the compositor while the page is busy.
    expect(picture?.body.match(/transition: ([^;]+);/)?.[1]).toBe(
      `--gl-picture ${ground.exec(page?.body ?? '')?.[1]} ease`,
    )
    expect(picture?.body).toContain('opacity: var(--gl-picture);')
    const goes = rules.find(({ body }) => body.includes('transition-timing-function: ease-in;'))
    expect(goes?.name).toBe(`${picture?.name}:not(:has(~ .nd[data-shows='home']))`)
    expect(read('backdrop.css')).toMatch(
      /html\[data-backdrop\] \.nd > \.nd-main \{\s*transition: background-color 220ms ease;/,
    )
  })

  it('has no picture left to fade in a chat as the glass comes, and turns round halfway', () => {
    expect(said?.name).toBe(
      "html[data-backdrop='start'] .yl-backdrop:not(:has(~ .nd[data-shows='home']))",
    )
    // One property for both ways: two would each begin at their own end.
    expect(rules.filter(({ body }) => /transition: opacity/.test(body))).toEqual([])
    expect(rules.filter(({ body }) => body.includes('--gl-picture:'))).toEqual([said])
  })

  it('takes nothing of the page’s own ground', () => {
    for (const { name } of rules) expect(name).not.toMatch(/nd-main|yl-page|f-set/)
  })
})

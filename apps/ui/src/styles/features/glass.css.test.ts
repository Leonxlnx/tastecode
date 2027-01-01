import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the looks were measured in a browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'glass.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '')
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, name, body]) => ({
  name: name!.replace(/\s+/g, ' ').trim(),
  body: body!,
}))

describe('the window as glass', () => {
  it('is never see-through in full screen or under a picture that is everywhere', () => {
    expect(rules.length).toBeGreaterThan(5)
    for (const { name } of rules)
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

  it('takes nothing of the page’s own ground', () => {
    for (const { name } of rules) expect(name).not.toMatch(/nd-main|yl-page|f-set/)
  })
})

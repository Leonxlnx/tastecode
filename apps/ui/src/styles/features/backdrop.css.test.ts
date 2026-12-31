import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the looks were measured in a browser.
const css = (name: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), name), 'utf8')
const share = (rule: RegExpMatchArray | null) => Number(rule?.[1])

describe('a chat over a picture of its person', () => {
  const real = share(
    css('backdrop.css').match(
      /\[data-backdrop='app'\][^{]*\.yl-msg__bubble \{\s*background: color-mix\(in srgb, var\(--nd-text\) (\d+)%, transparent\);/,
    ),
  )

  it('keeps what the person wrote on a plate that can be seen, whatever grey the picture has', () => {
    expect(real).toBeGreaterThanOrEqual(8)
  })

  it('lights the row under the pointer with the page’s colour in the light, less than the chosen one', () => {
    const sheet = css('backdrop.css')
    const chosen = share(sheet.match(/--bd-lit: var\(--nd-main-bg\);\s*--bd-lit-share: ([\d.]+);/))
    const hover = share(
      sheet.match(
        /\[data-theme='light'\][^{]*> \.nd-rail \{\s*--nd-row-hover: rgb\(from var\(--bd-lit\) r g b \/ ([\d.]+)\);/,
      ),
    )
    expect(hover).toBeGreaterThanOrEqual(0.25)
    expect(hover).toBeLessThan(chosen)
  })

  it('lights the open tab on New chat as a shape of its own, not as a tab with nothing under it', () => {
    const tab = "html[data-backdrop] .nd[data-shows='home'] > .nd-views .yl-on"
    const rule = (name: string) => css('backdrop.css').split(`${name} {`)[1]?.split('}')[0]
    expect(rule(tab)).toContain('bottom: var(--nd-tab-top);')
    expect(rule(`${tab} > ::after`)).toContain('content: none;')
    expect(rule(`${tab}__l`)).toContain('var(--yl-r-control) 0 0 var(--yl-r-control);')
    expect(rule(`${tab}__r`)).toContain('0 var(--yl-r-control) var(--yl-r-control) 0;')
  })

  it('writes the time as strong as the name on every lit row, also on one of several chosen', () => {
    expect(css('backdrop.css')).toMatch(
      /\.yl-crow:is\(\[data-current\], \[data-chosen\]\) \{\s*--nd-text-3: var\(--nd-text\);/,
    )
  })

  it('has the same plate in the preview in Settings', () => {
    const mini = share(
      css('looks.css').match(
        /\[data-pictured\] \.f-mini__asked \{\s*background: color-mix\(in srgb, var\(--m-text\) (\d+)%, transparent\);/,
      ),
    )
    expect(mini).toBe(real)
  })
})

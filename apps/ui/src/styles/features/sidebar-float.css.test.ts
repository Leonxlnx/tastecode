import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// Nothing is laid out here, so this reads the rules; the line was seen beside an open panel in a
// real browser.
const read = (name: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), name), 'utf8')

it('asks for the widths that aren’t handed down before it goes by them', () => {
  // Beside an open panel it stood at the chat's left edge: --yl-panel-w is not handed down.
  const kept = [
    ...read('../desktop.css').matchAll(/@property (--[\w-]+) \{[^}]*inherits:\s*false/g),
  ].map(([, name]) => name!)
  expect(kept).toContain('--yl-panel-col')
  const rules = [...read('sidebar.css').matchAll(/\.f-sidebar-float \{([^}]*)\}/g)].map(
    ([, body]) => body!,
  )
  expect(rules.some((body) => /right:\s*var\(--yl-panel-col\)/.test(body))).toBe(true)
  for (const body of rules)
    for (const [, name] of body.matchAll(/var\((--[\w-]+)/g))
      if (kept.includes(name!)) expect(body).toContain(`${name}: inherit`)
})

it('has the room for it over the page, and over a panel in front of the page', () => {
  const page = /\n\.nd-main > \.yl-page \{([^}]*)\}/.exec(read('../desktop.css'))![1]!
  expect(page).toContain('--yl-said-h: inherit')
  expect(page).toMatch(/inset:\s*var\(--yl-said-h\) 0 0/)
  const panel = /data-cramped\]\) \.yl-panel__card \{([^}]*)\}/.exec(read('../panel.css'))![1]!
  expect(panel).toContain('padding-top: var(--yl-said-h)')
  // From the top of the card on, so what it takes there is its own height.
  expect(read('sidebar.css')).toMatch(/\n\.f-sidebar-float \{[^}]*top:\s*var\(--nd-head-h\);/)
})

it('stands under Settings: over it, it covered a row’s choice for as long as the server was away', () => {
  const layer = (css: string) => Number(/z-index:\s*(\d+)/.exec(css)?.[1])
  const line = /\n\.f-sidebar-float \{([^}]*)\}/.exec(read('sidebar.css'))![1]!
  const sheet = [...read('settings-sheet.css').matchAll(/z-index:\s*\d+/g)].map(([one]) =>
    layer(one),
  )
  expect(sheet.length).toBeGreaterThan(0)
  expect(layer(line)).toBeLessThan(Math.min(...sheet.filter((one) => one > 30)))
})

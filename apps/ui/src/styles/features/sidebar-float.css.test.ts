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

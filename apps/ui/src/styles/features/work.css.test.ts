import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'subagents.css'),
  'utf8',
)

// `visibility: hidden` takes the words out of what a screen reader says of the row it stands on.
it('keeps how and when a subagent ended in its row’s name while the buttons lie over it', () => {
  const rules = [...css.matchAll(/([^{}]*\.f-subagents-when)\s*\{([^}]*)\}/g)]
  const over = rules.find(([, selector]) => /:hover/.test(selector!))!
  expect(over[2]).toMatch(/opacity:\s*0/)
  expect(css).not.toMatch(/visibility:\s*hidden/)
  // The focus a click leaves on the row does not keep them away once the pointer has gone.
  expect(over[1]).toMatch(/:focus-visible/)
  expect(over[1]).not.toMatch(/focus-within/)
})

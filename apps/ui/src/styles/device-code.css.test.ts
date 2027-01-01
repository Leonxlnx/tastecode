import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'features/device-settings.css'),
  'utf8',
)
const code = css.match(/\n\.f-dev-code \{([^}]*)\}/)?.[1] ?? ''

// At 560 wide its last line was cut through the letters, and its first ended at the first hyphen.
it('shows the invitation code in whole lines, each of them full', () => {
  expect(code).toMatch(/word-break: break-all;/)
  const line = code.match(/font: \S+ \S+ \/ (\d+)px/)?.[1]
  const edge = Number(code.match(/border-width: (\d+)px 0;/)?.[1])
  // Scrolled, nothing of the next line is seen in the room under the last one.
  expect(code).toMatch(/\n\s*padding: 0 \d+px;/)
  expect(code).toMatch(/box-sizing: border-box;/)
  expect(code).toMatch(new RegExp(`max-height: calc\\(${2 * edge}px \\+ \\d+ \\* ${line}px\\);`))
})

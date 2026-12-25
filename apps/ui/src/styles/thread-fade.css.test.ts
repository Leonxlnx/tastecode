import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'chat.css'),
  'utf8',
)
const rule = (name: string) => css.split(`\n${name} {\n`)[1]!.split('\n}')[0]!

// The fade over the prompt bar reached 28 px into the newest line: read at the end of a chat, it
// and the buttons of an approval were grey.
it('fades only the room under the last row at the end of a chat', () => {
  const fade = Number(/#000 calc\(100% - (\d+)px\)/.exec(rule('.yl-thread__scroll'))![1])
  const room = Number(/padding: \d+px 0 (\d+)px/.exec(rule('.yl-thread__col'))![1])
  expect(fade).toBeGreaterThan(0)
  expect(fade).toBeLessThanOrEqual(room)
})

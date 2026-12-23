// Writes src/guide.ts from docs/THEMES.md: the packaged app carries the text in its code, so the
// app's own tools can hand it to an agent. `node packages/themes/guide.mjs` after editing the page.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const text = readFileSync(path.join(here, '..', '..', 'docs', 'THEMES.md'), 'utf8').replaceAll(
  '\r\n',
  '\n',
)
const lines = text
  .split('\n')
  .map(
    (line) =>
      `  ${JSON.stringify(line).replaceAll("'", "\\'").replace(/^"|"$/g, "'").replaceAll('\\"', '"')},`,
  )
writeFileSync(
  path.join(here, 'src', 'guide.ts'),
  `/** docs/THEMES.md as the app tools hand it to an agent. Written by guide.mjs, not by hand. */
export const THEME_GUIDE = [
${lines.join('\n')}
].join('\\n')
`,
)

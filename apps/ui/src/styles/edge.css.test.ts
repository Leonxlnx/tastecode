import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// No layout here, so this reads the rule; the look was seen in the side chat's first question.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
).replace(/\r\n/g, '\n')

it('keeps the edge clear where nothing scrolls, and drawn once something is scrolled past', () => {
  const rule =
    /@supports \(animation-timeline: scroll\(\)\) \{\n {2}\.yl-edge::after \{([^}]*)\}/.exec(
      css,
    )?.[1]
  expect(rule).toMatch(/\n\s*opacity: 0;/)
  const frames = /@keyframes yl-edge-fade \{([\s\S]*?)\n\}/.exec(css)?.[1]
  expect(frames).toMatch(/to \{\s*opacity: 1;/)
})

it('ends at the side chat’s own padding, so its list does not scroll sideways', () => {
  const list = /\n\.yl-side__thread\.yl-side__thread \{([^}]*)\}/.exec(css)?.[1]
  const edge = /\n\.yl-side__thread > \.yl-edge \{([^}]*)\}/.exec(css)?.[1]
  const right = /padding-right: (\d+px)/.exec(list ?? '')?.[1]
  expect(right).toBeDefined()
  expect(edge).toMatch(new RegExp(`margin: \\S+ -${right} calc\\(.*\\) -18px;`))
})

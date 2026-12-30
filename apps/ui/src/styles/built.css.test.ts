import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { build } from 'vite'

const styles = path.dirname(fileURLToPath(import.meta.url))
const FILES = ['desktop.css', 'panel.css', 'chat.css']
const written = FILES.map((file) => readFileSync(path.join(styles, file), 'utf8')).join('\n')
const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'built-css-'))
let built = ''

/** The declarations of one property, however the sheet is set. */
const all = (css: string, property: string) =>
  [...css.matchAll(new RegExp(`(?<=[{;\\s])${property}:([^;}]+)`, 'g'))].map((one) => one[1]!)

// The style sheets as the app gets them: made by the build's own settings.
beforeAll(async () => {
  const made = await build({
    configFile: path.join(styles, '../../vite.config.ts'),
    root: styles,
    publicDir: false,
    logLevel: 'silent',
    build: {
      write: false,
      outDir: emptyDir,
      rolldownOptions: { input: FILES.map((file) => path.join(styles, file)) },
    },
  })
  built = [made]
    .flat()
    .flatMap((one) => ('output' in one ? one.output : []))
    .map((one) => (one.type === 'asset' && one.fileName.endsWith('.css') ? String(one.source) : ''))
    .join('\n')
}, 60_000)

afterAll(() => rmSync(emptyDir, { recursive: true, force: true }))

// The soft edges of what scrolls follow the scrolling by it. In the short form of `animation` no
// browser knows it: the whole line is dropped there, and the edge is hard.
it('keeps what an animation follows out of its short form', () => {
  const follows = all(written, 'animation-timeline').length
  expect(follows).toBeGreaterThan(5)
  expect(all(built, 'animation-timeline')).toHaveLength(follows)
  expect(all(built, 'animation').filter((one) => /\b(?:scroll|view)\(/.test(one))).toEqual([])
})

it('lets a table that is wider than the chat fade out on the side with more to see', () => {
  const table = [...built.matchAll(/\.yl-md__table\{([^}]*)\}/g)].map((one) => one[1]).join(';')
  expect(table).toMatch(/mask-image:linear-gradient\(to right,.*--yl-fade-end/)
  expect(table).toMatch(/animation-timeline:scroll\(self x\),scroll\(self x\)/)
})

// A mask that is always there took the last letters of a name that ends before its place does. A
// browser that can't follow the scrolling keeps that one: better than a name cut off hard.
it('fades a chat’s name only where it is cut', () => {
  const [always, cut, ...more] = [...built.matchAll(/\.yl-crow__title\{([^}]*mask-image[^}]*)\}/g)]
  expect(more).toEqual([])
  expect(always![1]).toMatch(/mask-image:linear-gradient\([^;]*18px\)/)
  expect(built.slice(0, cut!.index)).toMatch(/@supports \(animation-timeline: ?scroll\(\)\)\{$/)
  expect(cut![1]).toMatch(/--yl-fade-end:0px;/)
  expect(cut![1]).toMatch(/mask-image:linear-gradient\([^;]*var\(--yl-fade-end\)\)/)
  expect(cut![1]).toMatch(/animation-timeline:scroll\(self x\)/)
  // A row that leaves the list is a picture without animations (flip.ts): there it always fades.
  expect(built).toMatch(/\.yl-still \.yl-crow__title\{--yl-fade-end:18px;?\}/)
})

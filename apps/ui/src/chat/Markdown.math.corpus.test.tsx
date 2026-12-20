// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOLLAR_CORPUS } from './math.corpus'

vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
  listAllFiles: async () => ({ files: [] }),
  listFolder: async () => ({ entries: [] }),
}))
vi.mock('../icons', () => ({
  DuplicateIcon: () => null,
  PlusIcon: () => null,
  RunningIcon: () => null,
}))
vi.mock('../Tip', () => ({ Tip: () => null }))

const { Markdown } = await import('./Markdown')
const { loadMath } = await import('./MathFormula')

let box: HTMLDivElement
let root: Root

beforeAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await loadMath()
})
beforeEach(() => {
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

const show = (text: string, live = false) =>
  act(() => root.render(<Markdown text={text} live={live} />))
/** The TeX of every drawn formula, in order. */
const drawnTex = () =>
  [...box.querySelectorAll('.yl-math:not(.yl-math--source)')].map(
    (node) => node.querySelector('annotation[encoding="application/x-tex"]')?.textContent,
  )

describe('the dollar rule on real cases', () => {
  it('has at least 80 cases', () => {
    expect(DOLLAR_CORPUS.length).toBeGreaterThanOrEqual(80)
  })

  it.each(DOLLAR_CORPUS)('%s', (text, formulas) => {
    show(text)
    expect(drawnTex()).toEqual(formulas)
    expect(box.querySelectorAll('.yl-math--source')).toHaveLength(0)
    // A settled live reply draws the same.
    show(text, true)
    expect(drawnTex()).toEqual(formulas)
  })
})

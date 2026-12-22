// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GRADIENT_DISPLAY, GRADIENT_INLINE, GRADIENT_REPLY } from './math.fixture'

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
const { HOLD_INLINE, HOLD_LINES } = await import('./math')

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
const drawn = (scope: ParentNode = box) => [
  ...scope.querySelectorAll('.yl-math:not(.yl-math--source)'),
]
const sources = () => [...box.querySelectorAll('.yl-math--source')].map((node) => node.textContent)
/** The TeX KaTeX kept for screen readers and copying, one per drawn formula. */
const tex = (node: Element) =>
  node.querySelector('annotation[encoding="application/x-tex"]')?.textContent

describe('formulas in a reply', () => {
  it('draws every formula of the gradient-descent reply and leaves no TeX as text', () => {
    show(GRADIENT_REPLY)
    const inline = drawn().filter((node) => !node.classList.contains('yl-math--display'))
    const display = drawn().filter((node) => node.classList.contains('yl-math--display'))
    expect(inline.map(tex)).toEqual(GRADIENT_INLINE)
    expect(display).toHaveLength(GRADIENT_DISPLAY)
    expect(display.every((node) => node.querySelector('.katex-display'))).toBe(true)
    expect(tex(display[1]!)).toContain(String.raw`\qquad\Longrightarrow\qquad`)
    expect(sources()).toEqual([])
    const text = [...box.querySelectorAll('p, h3')].map((node) => node.textContent).join('\n')
    expect(text).not.toContain('$')
    expect(text).toContain('(factor ')
    // A screen reader gets MathML for each formula.
    expect(box.querySelectorAll('.katex-mathml math')).toHaveLength(
      GRADIENT_INLINE.length + GRADIENT_DISPLAY,
    )
  })

  it('draws the four notations', () => {
    show(String.raw`In a line \(a^2 + b^2\) and $c^2$ and $$e^{i\pi}$$.

\[
\sum_{k=1}^{n} k = \frac{n(n+1)}{2}
\]

$$\int_0^1 x\,dx$$`)
    expect(drawn()).toHaveLength(5)
    expect(sources()).toEqual([])
  })

  it('draws a bare number between dollars, and still leaves prices alone', () => {
    show(
      'The partial sums level off near $1.6449$. Stopping early gives an error of about $0.095$.\n\n' +
        'It costs $5 and $10, or $5-$10, cost $3 today; US$5; $3,$4. Set $HOME.',
    )
    expect(drawn().map(tex)).toEqual(['1.6449', '0.095'])
    expect(box.textContent).not.toContain('$1.6449$')
    expect(box.textContent).toContain(
      'It costs $5 and $10, or $5-$10, cost $3 today; US$5; $3,$4. Set $HOME.',
    )
  })

  it('draws an interval and a primed letter between dollars, as a real agent writes them', () => {
    show(
      "Compared with bisection on $[1, 2]$, which is slower. Newton needs $f'$ and $y''$; " +
        'on $(0, 1]$ and $(a, b)$ it converges.\n\nIt costs $5 and $10, or $5-$10; US$5. Set $HOME.',
    )
    expect(drawn().map(tex)).toEqual(['[1, 2]', "f'", "y''", '(0, 1]', '(a, b)'])
    expect(box.textContent).not.toContain('$[1, 2]$')
    expect(box.textContent).not.toContain("$f'$")
    expect(box.textContent).toContain('It costs $5 and $10, or $5-$10; US$5. Set $HOME.')
  })

  it('leaves prices, variables and code alone', () => {
    show(
      'It costs $5 and $10, or US$5; cost $3 today. Set $HOME and $PATH.\n\n' +
        'In code `$x^2$` and `\\(y\\)` stay code.\n\n```tex\n$$a^2$$\n```',
    )
    expect(drawn()).toHaveLength(0)
    expect(box.textContent).toContain(
      'It costs $5 and $10, or US$5; cost $3 today. Set $HOME and $PATH.',
    )
    expect([...box.querySelectorAll('code')].map((node) => node.textContent)).toContain('$x^2$')
    expect(box.querySelector('pre')?.textContent).toContain('$$a^2$$')
  })

  it('shows a formula KaTeX cannot read as its source, quietly', () => {
    show('Broken: $\\frac{1}{$ and\n\n$$\n\\begin{matrix} a \\\\ b\n$$\n\nafter')
    expect(drawn()).toHaveLength(0)
    expect(sources()).toEqual(['$\\frac{1}{$', '$$\n\\begin{matrix} a \\\\ b\n$$'])
    expect(box.querySelector('.katex-error')).toBeNull()
    expect(box.textContent).toContain('after')
  })

  it('holds a half-arrived formula back until it closes, then draws it once', () => {
    const at = GRADIENT_REPLY.indexOf('$$\nx_n = (1')
    const cut = GRADIENT_REPLY.indexOf('\\qquad\\Longrightarrow', at)
    show(GRADIENT_REPLY.slice(0, cut), true)
    // The first display formula is closed and drawn; the second is still open: a quiet line holds its place.
    expect(drawn().filter((node) => node.classList.contains('yl-math--display'))).toHaveLength(1)
    expect(box.textContent).not.toContain('x_n = (1 - 2\\eta)^n')
    expect(box.querySelectorAll('.yl-math--pending')).toHaveLength(1)
    const above = [...box.querySelectorAll('.yl-md > *')].slice(0, 4)

    // Half an inline formula is held back too.
    show(GRADIENT_REPLY.slice(0, GRADIENT_REPLY.indexOf('\\varepsilon$') + 4), true)
    expect(box.textContent).toContain('a tolerance')
    expect(box.textContent).not.toContain('$\\var')

    show(GRADIENT_REPLY, true)
    expect(drawn().filter((node) => node.classList.contains('yl-math--display'))).toHaveLength(
      GRADIENT_DISPLAY,
    )
    expect(sources()).toEqual([])
    // What was above the open formula is the same elements: nothing above it was drawn again.
    expect([...box.querySelectorAll('.yl-md > *')].slice(0, 4)).toEqual(above)
  })
})

describe('a formula still arriving', () => {
  /** The reply's text as a reader sees it: drawn formulas left out (their MathML holds the TeX). */
  const seen = () => {
    const copy = box.cloneNode(true) as HTMLElement
    for (const node of copy.querySelectorAll('.yl-math:not(.yl-math--source)')) node.remove()
    return copy.textContent ?? ''
  }

  it('never shows the TeX of an open formula while the gradient reply streams', () => {
    const raw: string[] = []
    for (let end = 1; end <= GRADIENT_REPLY.length; end += 3) {
      show(GRADIENT_REPLY.slice(0, end), true)
      const text = seen()
      if (/\$|\\frac|\\eta|\\varepsilon|\\qquad/.test(text)) raw.push(`${end}: ${text.slice(-40)}`)
    }
    expect(raw).toEqual([])
    show(GRADIENT_REPLY, true)
    expect(drawn()).toHaveLength(GRADIENT_INLINE.length + GRADIENT_DISPLAY)
  })

  it('stands a quiet line where an open display formula will draw', () => {
    show('So it converges when:\n\n$$\n|1 - 2\\eta| < 1', true)
    expect(box.querySelectorAll('.yl-math--pending')).toHaveLength(1)
    expect(seen()).toBe('So it converges when:')
    show('So it converges when:\n\n$$\n|1 - 2\\eta| < 1\n$$', true)
    expect(box.querySelector('.yl-math--pending')).toBeNull()
    expect(drawn()).toHaveLength(1)
  })

  it('shows prices, variables and code at once', () => {
    const text =
      'It costs $5 and $10, or cost $3 today. Set $HOME and $PATH. In code `$x^2$` and `\\(y` stay.'
    for (let end = 1; end <= text.length; end++) {
      const part = text.slice(0, end)
      // A dollar that has just arrived, or one before a single letter or a number still arriving,
      // may still open a formula: the next character decides.
      if (/\$(?:[A-Za-z]|\d+(?:[.,]\d*)*)?$/.test(part)) continue
      // Code that has begun is drawn as code (steady.ts).
      const open = part.split('`').length % 2 === 0
      show(!open ? part : part.endsWith('`') ? part.slice(0, -1) : `${part}\``)
      const whole = seen()
      show(part, true)
      expect(seen()).toBe(whole)
    }
  })

  it('shows the text of a formula left open when the reply ends', () => {
    show('The result is $\\frac{1}{2', true)
    expect(seen()).toBe('The result is')
    show('The result is $\\frac{1}{2')
    expect(seen()).toBe('The result is $\\frac{1}{2')
  })

  it('holds a number formula while it arrives and lets a price go at the next character', () => {
    const text =
      'The partial sums level off near $1.6449$. Stopping early gives an error of about $0.095$.'
    const raw: string[] = []
    for (let end = 1; end <= text.length; end++) {
      show(text.slice(0, end), true)
      if (seen().includes('$')) raw.push(`${end}: ${seen().slice(-30)}`)
    }
    expect(raw).toEqual([])
    expect(drawn().map(tex)).toEqual(['1.6449', '0.095'])
    show('It costs $5', true)
    expect(seen().trim()).toBe('It costs')
    show('It costs $5 ', true)
    expect(seen().trim()).toBe('It costs $5')
    show('It costs $5 and $10,', true)
    expect(seen().trim()).toBe('It costs $5 and')
    show('It costs $5 and $10, ', true)
    expect(seen().trim()).toBe('It costs $5 and $10,')
  })

  it('stops holding past the bound', () => {
    const long = `Then $\\alpha ${'x'.repeat(HOLD_INLINE)}`
    show(long, true)
    expect(seen()).toBe(long)
    const block = `Then\n\n$$\n${Array.from({ length: HOLD_LINES }, (_, i) => `a_${i}`).join('\n')}`
    show(block, true)
    expect(box.querySelector('.yl-math--pending')).toBeNull()
    expect(seen()).toContain('a_39')
  })
})

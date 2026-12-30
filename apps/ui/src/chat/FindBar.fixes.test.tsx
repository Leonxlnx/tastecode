// @vitest-environment happy-dom
import { act, Component, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../pages/SwapText', () => ({ SwapText: ({ text }: { text: string }) => text }))

const { FindBar } = await import('./FindBar')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  override render() {
    if (this.state.error) return <div data-crashed>{this.state.error.message}</div>
    return this.props.children
  }
}

let root: Root
let page: HTMLElement
let marks: Map<string, { ranges: Range[] }>

async function mountWith(html: string, initialQuery?: string) {
  page.innerHTML = `<div id="scroll"><div id="column">${html}</div></div><div id="bar"></div>`
  const scroller = page.querySelector<HTMLElement>('#scroll')!
  scroller.scrollTo = (() => {}) as typeof scroller.scrollTo
  root = createRoot(page.querySelector('#bar')!)
  await act(async () =>
    root.render(
      <Boundary>
        <FindBar
          column={{ current: page.querySelector<HTMLElement>('#column') }}
          scroller={{ current: scroller }}
          whole
          live={false}
          boxOf={() => null}
          comes={() => false}
          onSearch={() => {}}
          onReveal={() => {}}
          onClose={() => {}}
          ask={initialQuery ? { query: initialQuery, item: '', run: 1 } : null}
        />
      </Boundary>,
    ),
  )
}

const type = (text: string) =>
  act(async () => {
    const field = page.querySelector<HTMLInputElement>('.yl-find__field')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })

const count = () => page.querySelector('.yl-find__count')?.textContent
const allRanges = () => marks.get('yl-find')?.ranges ?? []
const currentRange = () => marks.get('yl-find-now')?.ranges[0]

beforeEach(() => {
  marks = new Map()
  vi.stubGlobal(
    'Highlight',
    class {
      ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    },
  )
  vi.stubGlobal('CSS', { escape: CSS.escape, highlights: marks })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  page = document.createElement('div')
  document.body.append(page)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  page.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('S067: Turkish dotted İ and length-changing lowercase', () => {
  it('finds "stanbul" in "Merhaba İSTANBUL" without crashing or shifting offsets', async () => {
    await mountWith('<div><p>Merhaba İSTANBUL</p></div>')
    await type('stanbul')
    expect(page.querySelector('[data-crashed]')).toBeNull()
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('STANBUL')
  })

  it('finds "günler" in "İyi günler!" at the exact characters, not shifted right', async () => {
    await mountWith('<div><p>İyi günler!</p></div>')
    await type('günler')
    expect(page.querySelector('[data-crashed]')).toBeNull()
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('günler')
  })

  it('handles searching for İ itself, İSTANBUL, and i without crashing', async () => {
    await mountWith('<div><p>Merhaba İSTANBUL</p></div>')
    await type('İ')
    expect(page.querySelector('[data-crashed]')).toBeNull()
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('İ')

    await type('İSTANBUL')
    expect(page.querySelector('[data-crashed]')).toBeNull()
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('İSTANBUL')

    await type('i')
    expect(page.querySelector('[data-crashed]')).toBeNull()
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('İ')
  })

  it('handles a prefilled query on a bare Turkish İ node without IndexSizeError', async () => {
    await mountWith('<div><p>İ</p></div>', 'İ')
    expect(page.querySelector('[data-crashed]')).toBeNull()
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('İ')
  })

  it('maps Turkish İ offsets accurately across inline formatting boundaries', async () => {
    await mountWith('<div><p>Merhaba <strong>İSTANBUL</strong> city</p></div>')
    await type('stanbul city')
    expect(page.querySelector('[data-crashed]')).toBeNull()
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('STANBUL city')
  })
})

describe('S070: Find across inline formatting and highlighted code spans', () => {
  it('finds phrases across inline code, bold, and links with exact DOM range endpoints', async () => {
    await mountWith(
      '<div>' +
        '<p>run <code>pnpm dev</code> first</p>' +
        '<p><strong>open the app</strong> in a browser</p>' +
        '<p>See <a href="https://example.com">the docs</a> today</p>' +
        '</div>',
    )

    await type('run pnpm dev')
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('run pnpm dev')
    expect(currentRange()?.startContainer).not.toBe(currentRange()?.endContainer)

    await type('open the app in a browser')
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('open the app in a browser')

    await type('See the docs')
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('See the docs')
  })

  it('finds multi-token expressions inside syntax-highlighted code blocks', async () => {
    await mountWith(
      '<div><div class="yl-md__code">' +
        '<span class="f-code-bar"><span class="f-code-lang">TypeScript</span>' +
        '<button class="f-code-pill">Wrap</button><button class="f-code-pill">Copy</button></span>' +
        '<pre><code><span class="f-code-g"><span class="f-code-l">' +
        '<span class="f-code-k">const</span> answer = <span class="f-code-fn">compute</span>(41) + 1' +
        '</span></span></code></pre>' +
        '</div></div>',
    )

    await type('const answer')
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('const answer')

    await type('compute(41)')
    expect(count()).toBe('1/1')
    expect(currentRange()?.toString()).toBe('compute(41)')

    // Toolbar chrome does not merge across buttons or into the code block.
    await type('WrapCopy')
    expect(allRanges()).toHaveLength(0)
    expect(count()).toBe('None')

    await type('Copyconst')
    expect(allRanges()).toHaveLength(0)
    expect(count()).toBe('None')
  })

  it('passes over the times that are seen under the pointer alone', async () => {
    await mountWith(
      '<div><p>I am done</p><p><span class="yl-said-at"><time>10:12 AM</time></span></p></div>',
    )

    await type('am')
    expect(count()).toBe('1/1')
    expect(currentRange()?.startContainer.textContent).toBe('I am done')
  })

  it('does not match across block boundaries or line breaks', async () => {
    await mountWith('<div><p>first para</p><p>second para</p><p>line one<br>line two</p></div>')

    await type('parasecond')
    expect(count()).toBe('None')

    await type('oneline')
    expect(count()).toBe('None')
  })
})

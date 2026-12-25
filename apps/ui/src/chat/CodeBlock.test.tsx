// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodeBlock } from './CodeBlock'
import { counted, keptPaint, paint, STREAM_MS } from './highlight'
import { Markdown } from './Markdown'

vi.mock('./store', () => ({ openLink: () => {} }))
vi.mock('../icons', () => ({
  DuplicateIcon: () => null,
  PlusIcon: () => null,
  RunningIcon: () => null,
}))
vi.mock('../Tip', () => ({ Tip: () => null }))

let page: HTMLDivElement
let root: Root

beforeAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Every block counts as in view (the observer is the browser's).
  vi.stubGlobal('IntersectionObserver', undefined)
  // The grammar is loaded before the clock is held.
  await paint('ts', 'let warm = 1', false)
})

beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
  vi.useRealTimers()
})

const draw = (node: React.ReactNode) => act(async () => root.render(node))

describe('CodeBlock', () => {
  it('paints a streaming block a few times in all, not once per piece of text', async () => {
    vi.useFakeTimers()
    const before = counted.paints
    let text = ''
    // 120 pieces of text over 600 ms, as a reply streams.
    for (let i = 0; i < 120; i++) {
      text += i % 6 === 5 ? `const v${i} = ${i}\n` : `x${i} `
      await draw(<CodeBlock lang="ts" text={text} closed={false} />)
      await act(() => vi.advanceTimersByTimeAsync(5))
    }
    const streamed = counted.paints - before
    expect(streamed).toBeLessThanOrEqual(Math.ceil(600 / STREAM_MS) + 1)
    // Painted while it streamed: what's painted shows, the rest is plain after it.
    expect(page.querySelector('.f-code-k')).not.toBeNull()
    expect(page.querySelector('code')!.textContent).toBe(text)

    await draw(<CodeBlock lang="ts" text={text} closed />)
    await act(() => vi.advanceTimersByTimeAsync(STREAM_MS))
    // Closed, it's painted as it ends (if the last painting didn't already have all of it).
    expect(counted.paints - before).toBeLessThanOrEqual(streamed + 1)
    expect(page.querySelector('code')!.textContent).toBe(text)
    expect(keptPaint('ts', text)).toBeDefined()
  })

  it('takes its colours softly where it stood plain first, and at once where it was painted', async () => {
    const text = 'const soft = 1'
    await draw(<CodeBlock lang="ts" text={text} closed />)
    await vi.waitFor(() => expect(page.querySelector('.f-code-k')).not.toBeNull())
    expect(page.querySelector('.yl-md__code')!.hasAttribute('data-ink')).toBe(true)
    await draw(null)
    // Drawn again: its colours are kept, nothing changes under the eye.
    await draw(<CodeBlock lang="ts" text={text} closed />)
    expect(page.querySelector('.f-code-k')).not.toBeNull()
    expect(page.querySelector('.yl-md__code')!.hasAttribute('data-ink')).toBe(false)
  })

  it('draws a long block in groups of lines and leaves finished groups alone as it grows', async () => {
    vi.useFakeTimers()
    const line = (i: number) => `const v${i} = "s${i}" // ${i}\n`
    let text = ''
    for (let i = 0; i < 45; i++) text += line(i)
    await draw(<CodeBlock lang="ts" text={text} closed={false} />)
    await act(() => vi.advanceTimersByTimeAsync(STREAM_MS + 50))
    const groups = () => [...page.querySelectorAll('pre > code > .f-code-g')]
    expect(groups()).toHaveLength(3)
    const [first, second] = groups()
    const firstHtml = first!.innerHTML
    const firstNodes = [...first!.querySelectorAll('span')]
    expect(firstNodes.length).toBeGreaterThan(0)
    // 30 more lines, in pieces, painted on the way.
    for (let i = 45; i < 75; i++) {
      text += line(i)
      await draw(<CodeBlock lang="ts" text={text} closed={false} />)
      await act(() => vi.advanceTimersByTimeAsync(100))
    }
    await act(() => vi.advanceTimersByTimeAsync(STREAM_MS + 50))
    expect(groups()).toHaveLength(4)
    // The first groups are the same elements, with the same spans and the same colours.
    expect(groups()[0]).toBe(first)
    expect(groups()[1]).toBe(second)
    expect(first!.innerHTML).toBe(firstHtml)
    expect([...first!.querySelectorAll('span')].every((span, i) => span === firstNodes[i])).toBe(
      true,
    )
    // The text is the block's, newlines and all: what a selection or Copy reads.
    expect(page.querySelector('code')!.textContent).toBe(text)
    await draw(<CodeBlock lang="ts" text={text + 'end'} closed />)
    await act(() => vi.advanceTimersByTimeAsync(STREAM_MS))
    expect(page.querySelector('code')!.textContent).toBe(text + 'end')
    expect(groups()[0]).toBe(first)
  })

  it('keeps his block and Copy, and adds the language, Wrap and Download beside it', async () => {
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    })
    await draw(<CodeBlock lang="py" text={'print("hi")'} closed />)
    expect(page.querySelector('.yl-md__code > pre > code')).not.toBeNull()
    expect(page.querySelector('.f-code-lang')!.textContent).toBe('Python')
    const buttons = [...page.querySelectorAll('button')].map((button) => button.textContent)
    expect(buttons).toEqual(['Wrap', 'Download', 'Copy'])
    expect(page.querySelectorAll('button')[2]!.getAttribute('aria-label')).toBe('Copy py code')
    await act(async () => page.querySelectorAll('button')[2]!.click())
    expect(written).toEqual(['print("hi")'])
    expect(page.querySelectorAll('button')[2]!.textContent).toBe('Copied')
  })

  it('says Copied only when the clipboard took it', async () => {
    // A window without the focus: the browser refuses the write.
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw new DOMException('Document is not focused.', 'NotAllowedError')
        },
      },
    })
    await draw(<CodeBlock lang="py" text={'print("hi")'} closed />)
    const copy = () => page.querySelectorAll('button')[2]!
    await act(async () => copy().click())
    expect(copy().textContent).toBe('Copy')
    expect(copy().getAttribute('aria-label')).toBe('Copy py code')
  })

  it('shows one mark and one word on Copy, before and after it copied', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => {} },
    })
    await draw(<CodeBlock lang="py" text={'print("hi")'} closed />)
    const copy = () => page.querySelector<HTMLButtonElement>('[data-copy]')!
    expect(copy().querySelectorAll('.f-code-icon')).toHaveLength(1)
    expect(copy().querySelectorAll('.f-code-word')).toHaveLength(1)
    await act(async () => copy().click())
    expect(copy().querySelectorAll('.f-code-icon')).toHaveLength(1)
    expect(copy().querySelectorAll('.f-code-word')).toHaveLength(1)
    expect(copy().textContent).toBe('Copied')
  })

  it('wraps every block at once, and keeps the choice', async () => {
    await draw(
      <>
        <CodeBlock lang="ts" text="const a = 1" closed />
        <CodeBlock lang="" text="plain" closed />
      </>,
    )
    const blocks = () => [...page.querySelectorAll('.yl-md__code')]
    expect(blocks().every((block) => !block.hasAttribute('data-wrap'))).toBe(true)
    await act(async () => page.querySelector<HTMLButtonElement>('.f-code-pill')!.click())
    expect(blocks().every((block) => block.hasAttribute('data-wrap'))).toBe(true)
    expect(page.querySelector('.f-code-pill')!.getAttribute('aria-pressed')).toBe('true')
    expect(page.querySelector('pre')!.style.whiteSpace).toBe('pre-wrap')
    expect(localStorage.getItem('yolren.chat.codeWrap')).toBe('on')
    await act(async () => page.querySelector<HTMLButtonElement>('.f-code-pill')!.click())
    expect(localStorage.getItem('yolren.chat.codeWrap')).toBe('off')
  })
})

describe('Markdown fences', () => {
  it('draws a fence as a code block, closed or still arriving', async () => {
    vi.useFakeTimers()
    const before = counted.paints
    await draw(<Markdown text={'Before\n\n```ts\nconst open = 1'} />)
    // Still arriving: not painted at once.
    expect(counted.paints).toBe(before)
    expect(page.querySelector('.f-code-lang')!.textContent).toBe('TypeScript')
    await draw(<Markdown text={'Before\n\n```ts\nconst open = 1\n```\n\nAfter'} />)
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(counted.paints).toBe(before + 1)
    expect(page.querySelector('.f-code-k')?.textContent).toBe('const')
    expect(page.textContent).toContain('After')
  })
})

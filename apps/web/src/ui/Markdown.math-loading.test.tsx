// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Markdown } from './Markdown.js'

const mathLoaded = vi.hoisted(() => vi.fn())
vi.mock('@streamdown/math', async (importOriginal) => {
  mathLoaded()
  return importOriginal()
})

afterEach(cleanup)

it('loads math on demand when a formula arrives before idle', async () => {
  const view = render(<Markdown text={'- one\n- two'} />)
  await act(() => vi.dynamicImportSettled())
  await waitFor(() => {
    expect(view.container.querySelector('[data-streaming-markdown]')).toBeNull()
    expect(view.container.querySelectorAll('li')).toHaveLength(2)
  })
  expect(mathLoaded).not.toHaveBeenCalled()

  view.rerender(<Markdown text={'- one\n- $x$'} />)
  await act(() => vi.dynamicImportSettled())
  await waitFor(() => expect(view.container.querySelector('.katex')).toBeTruthy())
  expect(mathLoaded).toHaveBeenCalledOnce()
  // Compare the public renderer with the math-enabled pipeline, including
  // inputs whose first indication of math is a fence or raw HTML.
  const { CompletedMarkdown } = await import('./CompletedMarkdown.js')
  for (const text of [
    '$$x+y$$',
    '\\(a_1\\)',
    '\\[x^2\\]',
    'A broken \\(\\frac{1}{\\)',
    'It costs **$5** and $10.',
    '```math\nx^2\n```',
    '~~~m&#97;th\nx^2\n~~~',
    '<code class="language-math">x^2</code>',
    'An escaped \\$x and `$y$`.',
    '- one\n- two',
    '**bold** and [a link](https://example.com)',
  ]) {
    view.rerender(<Markdown key={text} text={text} />)
    const reference = render(<CompletedMarkdown text={text} />)
    await waitFor(() => expect(view.container.innerHTML).toBe(reference.container.innerHTML))
    reference.unmount()
  }
}, 15_000)

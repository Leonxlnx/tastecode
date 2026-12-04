// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Markdown } from './Markdown.js'

const mathLoaded = vi.hoisted(() => vi.fn())
vi.mock('@streamdown/math', async (importOriginal) => {
  mathLoaded()
  return importOriginal()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('warms math at idle after a math-free rich reply and renders the next formula immediately', async () => {
  const requestIdle = vi.fn<(callback: IdleRequestCallback) => number>().mockReturnValue(1)
  vi.stubGlobal('requestIdleCallback', requestIdle)
  const view = render(<Markdown text="Hello" />)
  await act(() => vi.dynamicImportSettled())
  expect(requestIdle).not.toHaveBeenCalled()

  view.rerender(<Markdown text={'- one\n- two'} />)
  await act(() => vi.dynamicImportSettled())
  expect(view.container.querySelector('[data-streaming-markdown]')).toBeNull()
  expect(view.container.querySelectorAll('li')).toHaveLength(2)
  expect(mathLoaded).not.toHaveBeenCalled()

  for (const [callback] of requestIdle.mock.calls) {
    callback({ didTimeout: false, timeRemaining: () => 10 })
  }
  await act(() => vi.dynamicImportSettled())
  expect(mathLoaded).toHaveBeenCalledOnce()

  const liveSelector = '[data-streaming-markdown]'
  const observer = new MutationObserver(() => {})
  observer.observe(view.container, { childList: true, subtree: true })
  view.rerender(<Markdown text="$$x$$" />)
  const inserted = observer.takeRecords().flatMap((record) => Array.from(record.addedNodes))
  observer.disconnect()
  expect(view.container.querySelector('.katex')).toBeTruthy()
  expect(
    inserted.some(
      (node) =>
        node instanceof Element && (node.matches(liveSelector) || node.querySelector(liveSelector)),
    ),
  ).toBe(false)
}, 15_000)

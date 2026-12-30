// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CopyCode } from './CopyCode'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const shell = window as unknown as { harness?: { writeClipboardText: (text: string) => unknown } }
let root: Root
let page: HTMLElement
const button = () => page.querySelector('button')!
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<CopyCode code="ABCD-1234" className="its-place" />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
  delete shell.harness
  vi.useRealTimers()
})

it('copies through the desktop window, which gives a page no clipboard of its own', async () => {
  vi.useFakeTimers()
  const written: string[] = []
  shell.harness = { writeClipboardText: async (text) => void written.push(text) }
  await act(async () => button().click())
  expect(written).toEqual(['ABCD-1234'])
  expect(button().textContent).toContain('Copied')
  await act(async () => vi.advanceTimersByTime(1600))
  expect(button().textContent).toBe('ABCD-1234')
})

it('never says it copied when it could not', async () => {
  shell.harness = { writeClipboardText: () => Promise.reject(new Error('no')) }
  await act(async () => button().click())
  expect(button().textContent).toContain('Not copied')
})

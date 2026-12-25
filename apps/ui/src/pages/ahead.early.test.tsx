// @vitest-environment happy-dom
import { act, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { early, loadAhead } from './ahead'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('draws a part whose code is there in the same step as its place', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', (one: () => void) => one())
  const load = vi.fn(async () => ({ default: () => <p>Settings</p> }))
  const Page = early(load)
  loadAhead(undefined, 10)
  await vi.advanceTimersByTimeAsync(10)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  expect(load).toHaveBeenCalledOnce()

  const page = document.createElement('div')
  const root = createRoot(page)
  const nothing = vi.fn(() => null)
  const Nothing = nothing
  await act(async () =>
    root.render(
      <Suspense fallback={<Nothing />}>
        <Page />
      </Suspense>,
    ),
  )
  expect(page.textContent).toBe('Settings')
  expect(nothing).not.toHaveBeenCalled()
  expect(load).toHaveBeenCalledOnce()
  await act(async () => root.unmount())
})

it('still comes when it is opened before its code is there', async () => {
  const Page = early(async () => ({ default: () => <p>Files</p> }))
  const page = document.createElement('div')
  const root = createRoot(page)
  await act(async () =>
    root.render(
      <Suspense fallback={null}>
        <Page />
      </Suspense>,
    ),
  )
  expect(page.textContent).toBe('Files')
  await act(async () => root.unmount())
})

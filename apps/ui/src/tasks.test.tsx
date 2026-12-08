// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** How many tasks the list holds, once drawn with the host in the given mode. */
async function shownTasks(demo: boolean) {
  vi.resetModules()
  vi.doMock('./host', () => ({ host: { demo } }))
  const { useTasks } = await import('./tasks')
  let count = -1
  function Probe() {
    count = useTasks().length
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  return { count, unmount: () => act(() => root.unmount()) }
}

describe('background tasks', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.doUnmock('./host')
  })

  it('starts empty in the app and with the engine, and nothing starts printing', async () => {
    const shown = await shownTasks(false)
    expect(shown.count).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    shown.unmount()
  })

  it('shows the examples only in the designer’s demo', async () => {
    const shown = await shownTasks(true)
    expect(shown.count).toBeGreaterThan(0)
    shown.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

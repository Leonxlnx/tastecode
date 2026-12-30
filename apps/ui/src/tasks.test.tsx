// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The tasks module reads the host's mode once, when it loads, so each mode needs a copy of
 * its own. Both load while this file is collected, not inside a test: a cold import waits
 * for the transform queue the whole suite shares, which under load outlasted the 5 s test
 * timeout, and the abandoned test then rendered into the next one.
 */
async function tasksFor(demo: boolean) {
  vi.resetModules()
  vi.doMock('./host', () => ({ host: { demo, on: () => () => {}, send: () => {} } }))
  const tasks = await import('./tasks')
  vi.doUnmock('./host')
  return tasks
}
const inApp = await tasksFor(false)
const inDemo = await tasksFor(true)

/** How many tasks the list holds, once drawn. */
async function shownTasks({ useTasks }: typeof inApp) {
  let count = -1
  function Probe() {
    count = useTasks().length
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  return { count, now: () => count, unmount: () => act(() => root.unmount()) }
}

describe('background tasks', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts empty in the app and with the engine, and nothing starts printing', async () => {
    const shown = await shownTasks(inApp)
    expect(shown.count).toBe(0)
    // It looks at the chat's steps once a second, for as long as anything shows the list.
    await act(async () => vi.advanceTimersByTime(20_000))
    expect(shown.now()).toBe(0)
    shown.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows the examples only in the designer’s demo', async () => {
    const shown = await shownTasks(inDemo)
    expect(shown.count).toBeGreaterThan(0)
    shown.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

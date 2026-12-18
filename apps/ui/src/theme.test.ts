// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A transition the browser skips: the swap still runs, `ready` rejects with an AbortError
// and `finished` resolves, as Chromium does when a second switch interrupts the first.
function skippedTransitions() {
  const started: string[] = []
  const start = (swap: () => void) => {
    swap()
    started.push(document.documentElement.dataset['theme'] ?? '')
    const skipped = new DOMException('Transition was skipped', 'AbortError')
    return {
      ready: Promise.reject(skipped),
      updateCallbackDone: Promise.resolve(),
      finished: Promise.resolve(),
      skipTransition: () => {},
    }
  }
  Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true })
  return started
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

let unhandled: unknown[]
const onUnhandled = (reason: unknown) => void unhandled.push(reason)

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  delete document.documentElement.dataset['theme']
  delete document.documentElement.dataset['themeSwap']
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  unhandled = []
  process.on('unhandledRejection', onUnhandled)
})

afterEach(() => {
  process.off('unhandledRejection', onUnhandled)
  vi.unstubAllGlobals()
  delete (document as { startViewTransition?: unknown }).startViewTransition
})

describe('theme switches', () => {
  it('leaves no unhandled rejection when the browser skips the transition', async () => {
    const started = skippedTransitions()
    const theme = await import('./theme')
    theme.startTheme()
    theme.setThemeChoice('dark')
    theme.setThemeChoice('light')
    await settled()
    expect(started).toEqual(['dark', 'light'])
    expect(document.documentElement.dataset['theme']).toBe('light')
    expect(document.documentElement.dataset['themeSwap']).toBeUndefined()
    expect(unhandled).toEqual([])
  })
})

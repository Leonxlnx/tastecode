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

  it('makes a change that comes while the first still waits for its frame after it', async () => {
    let turn = () => {}
    const start = (change: () => void) => {
      const updateCallbackDone = new Promise<void>((done) => {
        turn = () => done(change())
      })
      return { ready: Promise.resolve(), updateCallbackDone, finished: updateCallbackDone }
    }
    Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true })
    const theme = await import('./theme')
    const page: string[] = []
    const first = theme.crossfade(() => void page.push('first'), { x: 40.4, y: 80 })
    expect(document.documentElement.style.getPropertyValue('--turn-x')).toBe('40px')
    const second = theme.crossfade(() => void page.push('second'))
    turn()
    await Promise.all([first, second])
    expect(page).toEqual(['first', 'second'])
    await settled()
    expect(theme.faded()).toBeUndefined()
    expect(document.documentElement.dataset['turn']).toBeUndefined()
  })
})

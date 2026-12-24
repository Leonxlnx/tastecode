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
      return {
        ready: Promise.resolve(),
        updateCallbackDone,
        finished: updateCallbackDone,
        skipTransition: () => {},
      }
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

  // While a change is shown the browser gives a press to the page as a whole (seen in Edge 159:
  // pointerdown and click on <html>, nothing on the button), and finds the button again after it.
  it.each(['another look', 'another theme'])(
    'ends as something is pressed while it is shown, and the click goes there (%s)',
    async (what) => {
      let shown = false
      const start = (change: () => void) => {
        change()
        shown = true
        let end = () => {}
        const finished = new Promise<void>((done) => (end = done))
        return {
          ready: Promise.resolve(),
          updateCallbackDone: Promise.resolve(),
          finished,
          skipTransition: () => {
            shown = false
            end()
          },
        }
      }
      Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true })
      const button = document.createElement('button')
      button.innerHTML = '<span>Send</span>'
      const other = document.createElement('button')
      document.body.append(button, other)
      const clicks: [string, boolean][] = []
      button.addEventListener('click', (e) => clicks.push(['button', e.ctrlKey]))
      other.addEventListener('click', () => clicks.push(['other', false]))
      const at = (x: number) => (x < 100 ? button.firstElementChild! : other)
      document.elementFromPoint = (x) => (shown ? document.documentElement : at(x))
      const press = (down: number, up = down, more: MouseEventInit = {}) => {
        const root = document.documentElement
        const from = shown ? root : at(down)
        const init = { bubbles: true, clientY: 5 }
        from.dispatchEvent(new PointerEvent('pointerdown', { ...init, clientX: down }))
        const to = from === root || at(up) !== from ? root : from
        to.dispatchEvent(new MouseEvent('click', { ...init, clientX: up, ...more }))
      }
      const theme = await import('./theme')
      theme.startTheme()
      const change = () =>
        what === 'another look' ? theme.toggleLook() : void theme.crossfade(() => {})
      change()
      expect(shown).toBe(true)
      press(20, 20, { ctrlKey: true })
      expect(shown).toBe(false)
      expect(clicks).toEqual([['button', true]])
      expect(document.activeElement).toBe(button)
      await settled()
      // Not shown any more: the browser does it by itself, once.
      press(20)
      expect(clicks).toHaveLength(2)
      // Let go of over another button: that is no click on either.
      change()
      press(20, 200)
      expect(clicks).toHaveLength(2)
      button.remove()
      other.remove()
    },
  )
})

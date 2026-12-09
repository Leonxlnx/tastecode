// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyTheme,
  currentTheme,
  hexOfRgb,
  onThemeChange,
  readThemePreference,
  resetThemeForTests,
  resolveTheme,
  setThemePreference,
  startTheme,
  THEME_KEY,
} from './theme'

/** A matchMedia whose dark-scheme answer the test can flip, firing `change`. */
function fakeSystem(dark: boolean) {
  const listeners = new Set<() => void>()
  const query = {
    get matches() {
      return dark
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }
  vi.stubGlobal('matchMedia', () => query)
  return {
    set(next: boolean) {
      dark = next
      for (const listener of listeners) listener()
    },
  }
}

const root = () => document.documentElement

beforeEach(() => {
  localStorage.clear()
  resetThemeForTests()
  root().dataset['theme'] = 'light'
  root().style.colorScheme = ''
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('readThemePreference', () => {
  it('is light when nothing is kept, so nobody who never chose sees a change', () => {
    expect(readThemePreference()).toBe('light')
  })
  it('reads the three choices', () => {
    for (const one of ['light', 'dark', 'system'] as const) {
      localStorage.setItem(THEME_KEY, one)
      expect(readThemePreference()).toBe(one)
    }
  })
  it('is light for anything else and for unreadable storage', () => {
    localStorage.setItem(THEME_KEY, 'midnight')
    expect(readThemePreference()).toBe('light')
    const broken = {
      getItem: () => {
        throw new Error('SecurityError')
      },
    }
    expect(readThemePreference(broken)).toBe('light')
  })
})

describe('resolveTheme', () => {
  it('follows the system only for system', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
  })
})

describe('applyTheme', () => {
  it('sets data-theme and color-scheme', () => {
    applyTheme('dark')
    expect(root().dataset['theme']).toBe('dark')
    expect(root().style.colorScheme).toBe('dark')
    applyTheme('light')
    expect(root().dataset['theme']).toBe('light')
    expect(root().style.colorScheme).toBe('light')
  })
})

describe('startTheme', () => {
  it('leaves a window with no choice light, even on a dark system', () => {
    fakeSystem(true)
    startTheme()
    expect(root().dataset['theme']).toBe('light')
    expect(currentTheme()).toBe('light')
  })

  it('applies a kept dark choice', () => {
    fakeSystem(false)
    localStorage.setItem(THEME_KEY, 'dark')
    startTheme()
    expect(root().dataset['theme']).toBe('dark')
    expect(root().style.colorScheme).toBe('dark')
  })

  it('follows the system live while the choice is system, and stops when it is not', () => {
    const system = fakeSystem(false)
    localStorage.setItem(THEME_KEY, 'system')
    startTheme()
    const changes = vi.fn()
    onThemeChange(changes)
    expect(root().dataset['theme']).toBe('light')
    system.set(true)
    expect(root().dataset['theme']).toBe('dark')
    system.set(false)
    expect(root().dataset['theme']).toBe('light')
    expect(changes).toHaveBeenCalledTimes(2)
    setThemePreference('light')
    system.set(true)
    expect(root().dataset['theme']).toBe('light')
  })

  it('follows a change made in another window (the side chat)', () => {
    fakeSystem(false)
    startTheme()
    localStorage.setItem(THEME_KEY, 'dark')
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY }))
    expect(root().dataset['theme']).toBe('dark')
  })
})

describe('setThemePreference', () => {
  it('keeps the choice and applies it at once', () => {
    fakeSystem(false)
    startTheme()
    setThemePreference('dark')
    expect(localStorage.getItem(THEME_KEY)).toBe('dark')
    expect(root().dataset['theme']).toBe('dark')
    setThemePreference('light')
    expect(localStorage.getItem(THEME_KEY)).toBe('light')
    expect(root().dataset['theme']).toBe('light')
  })

  it('tells the desktop shell the choice, the theme and the painted frame colour', async () => {
    fakeSystem(false)
    const setUiTheme = vi.fn(() => Promise.resolve())
    vi.stubGlobal('harness', { isDesktop: true, setUiTheme })
    const frame = document.createElement('div')
    frame.className = 'nd'
    frame.style.backgroundColor = 'rgb(243, 244, 246)'
    document.body.append(frame)
    startTheme()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(setUiTheme).toHaveBeenLastCalledWith({
      preference: 'light',
      theme: 'light',
      background: '#f3f4f6',
    })
    frame.remove()
  })
})

describe('hexOfRgb', () => {
  it('turns an opaque rgb() into #rrggbb and refuses see-through or other forms', () => {
    expect(hexOfRgb('rgb(243, 244, 246)')).toBe('#f3f4f6')
    expect(hexOfRgb('rgb(16 16 17)')).toBe('#101011')
    expect(hexOfRgb('rgba(0, 0, 0, 1)')).toBe('#000000')
    expect(hexOfRgb('rgba(0, 0, 0, 0)')).toBeUndefined()
    expect(hexOfRgb('transparent')).toBeUndefined()
  })
})

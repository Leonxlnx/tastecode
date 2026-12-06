// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  ACCENT_KEY,
  BACKDROP_KEY,
  CODE_FONT_KEY,
  DEFAULT_FONT_SIZE_PX,
  FONT_SIZE_KEY,
  MAX_FONT_SIZE_PX,
  MIN_FONT_SIZE_PX,
  THEME_KEY,
  applyAccentPreference,
  applyBackdropPreference,
  applyCodeFontPreference,
  applyFontPreference,
  applyFontSizePreference,
  applyTheme,
  codeFontFamilyStack,
  colorSchemeForTheme,
  fontFamilyFromPreference,
  fontPreferenceForFamily,
  normalizeFontSizePx,
  readAccentPreference,
  readAppearancePreferences,
  appearanceKey,
  FONT_KEY,
  readBackdropPreference,
  readCodeFontPreference,
  readFontPreference,
  readFontSizePreference,
  readThemePreference,
} from './theme.js'

/**
 * Preference readers face whatever localStorage happens to contain — old
 * builds, hand edits, other apps on the same origin. Garbage must degrade to
 * the default, never to a broken UI state.
 */

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-font')
  document.documentElement.removeAttribute('data-code-font')
  document.documentElement.removeAttribute('data-font-size')
  document.documentElement.style.removeProperty('--font-ui')
  document.documentElement.style.removeProperty('--font-mono')
  document.documentElement.style.removeProperty('--font-size-scale')
  document.documentElement.classList.remove('dark')
  applyAccentPreference('neutral')
  applyBackdropPreference('default')
})

describe('preference readers', () => {
  it('inherits legacy preferences and restores independent mode values', () => {
    localStorage.setItem(FONT_KEY, 'inter')
    localStorage.setItem(ACCENT_KEY, 'ocean')
    expect(readAppearancePreferences().light).toEqual(readAppearancePreferences().dark)
    localStorage.setItem(appearanceKey(FONT_KEY, 'light'), 'serif')
    localStorage.setItem(appearanceKey(ACCENT_KEY, 'dark'), '#abc')
    localStorage.setItem(appearanceKey(BACKDROP_KEY, 'light'), '#fff')
    expect(readAppearancePreferences()).toEqual({
      light: { font: 'serif', accent: 'ocean', backdrop: '#FFFFFF' },
      dark: { font: 'inter', accent: '#AABBCC', backdrop: 'default' },
    })
  })

  it('defaults to the system theme when no choice is stored', () => {
    expect(readThemePreference()).toBe('system')
  })

  it('fall back to defaults on unknown stored values', () => {
    localStorage.setItem(THEME_KEY, 'solarized')
    localStorage.setItem(ACCENT_KEY, 'automatic')
    localStorage.setItem(BACKDROP_KEY, '42')
    expect(readThemePreference()).toBe('system')
    expect(readAccentPreference()).toBe('neutral')
    expect(readBackdropPreference()).toBe('default')
  })

  it('accept every advertised value', () => {
    for (const theme of ['system', 'light', 'dark']) {
      localStorage.setItem(THEME_KEY, theme)
      expect(readThemePreference()).toBe(theme)
    }
    localStorage.setItem(BACKDROP_KEY, 'midnight')
    expect(readBackdropPreference()).toBe('midnight')
  })

  it('falls back to system for the removed Codex theme', () => {
    localStorage.setItem(THEME_KEY, 'codex')
    expect(readThemePreference()).toBe('system')
  })

  it.each(['dark', 'light'] as const)('applies the %s browser color scheme', (theme) => {
    applyTheme(theme)

    expect(document.documentElement.dataset['theme']).toBe(theme)
    expect(document.documentElement.classList.contains('dark')).toBe(theme === 'dark')
    expect(colorSchemeForTheme(theme)).toBe(theme)
  })
})

describe('custom colors', () => {
  it('restores normalized custom colors from saved preferences', () => {
    localStorage.setItem(ACCENT_KEY, '#5e6ad2')
    localStorage.setItem(BACKDROP_KEY, '#fff')
    expect(readAccentPreference()).toBe('#5E6AD2')
    expect(readBackdropPreference()).toBe('#FFFFFF')
  })

  it.each(['#nope', '#12345678', '#12', '#ff00zz', '#fff; color:red'])(
    'rejects invalid stored color %s',
    (color) => {
      localStorage.setItem(ACCENT_KEY, color)
      localStorage.setItem(BACKDROP_KEY, color)
      expect(readAccentPreference()).toBe('neutral')
      expect(readBackdropPreference()).toBe('default')
    },
  )

  it('clears custom overrides when presets are restored', () => {
    const root = document.documentElement
    applyAccentPreference('#5E6AD2')
    applyBackdropPreference('#FFFFFF')
    expect(root.dataset['accent']).toBe('custom')
    expect(root.dataset['backdrop']).toBe('custom')
    expect(root.style.getPropertyValue('--custom-accent')).toBe('#5E6AD2')
    expect(root.style.getPropertyValue('--custom-backdrop')).toBe('#FFFFFF')

    applyAccentPreference('ocean')
    applyBackdropPreference('slate')
    expect(root.dataset['accent']).toBe('ocean')
    expect(root.dataset['backdrop']).toBe('slate')
    expect(root.style.getPropertyValue('--custom-accent')).toBe('')
    expect(root.style.getPropertyValue('--custom-backdrop')).toBe('')
  })
})

describe('font preference', () => {
  it('defaults both appearance modes to Inter, and a broken stored value to the system font', () => {
    expect(readFontPreference()).toBe('inter')
    expect(readAppearancePreferences().light.font).toBe('inter')
    expect(readAppearancePreferences().dark.font).toBe('inter')
    localStorage.setItem(FONT_KEY, 'unknown-font')
    expect(readFontPreference()).toBe('system')
  })

  it.each(['geist', 'inter', 'system', 'humanist', 'rounded', 'serif', 'mono'])(
    'preserves the saved %s font instead of replacing it with the default',
    (font) => {
      localStorage.setItem(FONT_KEY, font)
      expect(readFontPreference()).toBe(font)
    },
  )

  it('round-trips an installed font family and rejects malformed stored values', () => {
    const preference = fontPreferenceForFamily('  Atkinson Hyperlegible  ')

    expect(preference).toBe('local:Atkinson Hyperlegible')
    expect(fontFamilyFromPreference(preference!)).toBe('Atkinson Hyperlegible')
    localStorage.setItem('harness.font', preference!)
    expect(readFontPreference()).toBe(preference)

    localStorage.setItem('harness.font', 'local:Broken\nFamily')
    expect(readFontPreference()).toBe('system')
  })

  it('applies a quoted local family and clears it when returning to a preset', () => {
    applyFontPreference('local:Atkinson Hyperlegible')

    expect(document.documentElement.dataset['font']).toBe('local')
    expect(document.documentElement.style.getPropertyValue('--font-ui')).toBe(
      '"Atkinson Hyperlegible", system-ui, sans-serif',
    )

    applyFontPreference('inter')
    expect(document.documentElement.dataset['font']).toBe('inter')
    expect(document.documentElement.style.getPropertyValue('--font-ui')).toBe('')
  })
})

describe('code font preference', () => {
  it('defaults to geist-mono and rejects unknown or malformed stored values', () => {
    expect(readCodeFontPreference()).toBe('geist-mono')
    localStorage.setItem(CODE_FONT_KEY, 'unknown-mono')
    expect(readCodeFontPreference()).toBe('geist-mono')
    localStorage.setItem(CODE_FONT_KEY, 'local:Broken\nMono')
    expect(readCodeFontPreference()).toBe('geist-mono')
  })

  it('reads built-in and local code fonts and applies or clears --font-mono', () => {
    localStorage.setItem(CODE_FONT_KEY, 'system-mono')
    expect(readCodeFontPreference()).toBe('system-mono')
    expect(codeFontFamilyStack('system-mono')).toBe('var(--font-mono-system)')

    localStorage.setItem(CODE_FONT_KEY, 'local:JetBrains Mono')
    expect(readCodeFontPreference()).toBe('local:JetBrains Mono')

    applyCodeFontPreference('local:JetBrains Mono')
    expect(document.documentElement.dataset['codeFont']).toBe('local')
    expect(document.documentElement.style.getPropertyValue('--font-mono')).toBe(
      '"JetBrains Mono", ui-monospace, monospace',
    )

    applyCodeFontPreference('system-mono')
    expect(document.documentElement.dataset['codeFont']).toBe('system-mono')
    expect(document.documentElement.style.getPropertyValue('--font-mono')).toBe('')
  })
})

describe('font size preference', () => {
  it('defaults to 14.5px and rejects malformed stored values', () => {
    expect(readFontSizePreference()).toBe(DEFAULT_FONT_SIZE_PX)
    localStorage.setItem(FONT_SIZE_KEY, 'huge')
    expect(readFontSizePreference()).toBe(DEFAULT_FONT_SIZE_PX)
    localStorage.setItem(FONT_SIZE_KEY, '16px; color:red')
    expect(readFontSizePreference()).toBe(DEFAULT_FONT_SIZE_PX)
  })

  it('normalizes and clamps custom px values', () => {
    expect(normalizeFontSizePx('16')).toBe(16)
    expect(normalizeFontSizePx(' 13.5px ')).toBe(13.5)
    expect(normalizeFontSizePx(4)).toBe(MIN_FONT_SIZE_PX)
    expect(normalizeFontSizePx(99)).toBe(MAX_FONT_SIZE_PX)
    expect(normalizeFontSizePx(15.26)).toBe(15.3)
  })

  it('applies a custom scale and clears it when returning to the default size', () => {
    localStorage.setItem(FONT_SIZE_KEY, '16')
    expect(readFontSizePreference()).toBe(16)

    applyFontSizePreference(16)
    expect(document.documentElement.dataset['fontSize']).toBe('custom')
    expect(document.documentElement.style.getPropertyValue('--font-size-scale')).toBe(
      String(16 / DEFAULT_FONT_SIZE_PX),
    )

    applyFontSizePreference(DEFAULT_FONT_SIZE_PX)
    expect(document.documentElement.dataset['fontSize']).toBe('default')
    expect(document.documentElement.style.getPropertyValue('--font-size-scale')).toBe('')
  })
})

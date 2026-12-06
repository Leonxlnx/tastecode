import {
  normalizeHexColor,
  type AccentPreset,
  type BackdropPreset,
  type HexColor,
} from './theme-colors.js'

export type Theme = 'dark' | 'light'
export type ThemeColorScheme = 'dark' | 'light'
export type ThemePreference = Theme | 'system'
export type FontPreset = 'geist' | 'inter' | 'system' | 'humanist' | 'rounded' | 'serif' | 'mono'
export type LocalFontPreference = `local:${string}`
export type FontPreference = FontPreset | LocalFontPreference
export type CodeFontPreset = 'geist-mono' | 'system-mono'
export type CodeFontPreference = CodeFontPreset | LocalFontPreference
export type FontSizePreference = number
export type AccentPreference = AccentPreset | HexColor
export type BackdropPreference = BackdropPreset | HexColor
export type AppearancePreference = {
  font: FontPreference
  accent: AccentPreference
  backdrop: BackdropPreference
}
export type AppearancePreferences = {
  light: AppearancePreference
  dark: AppearancePreference
}

export function appearanceKey(key: string, theme: Theme): string {
  return `${key}.${theme}`
}

function readAppearanceValue(key: string, theme?: Theme): string | null {
  return (theme ? readStored(appearanceKey(key, theme)) : null) ?? readStored(key)
}

export function readAppearancePreferences(): AppearancePreferences {
  const read = (theme: Theme): AppearancePreference => ({
    font: readFontPreference(theme),
    accent: readAccentPreference(theme),
    backdrop: readBackdropPreference(theme),
  })
  return { light: read('light'), dark: read('dark') }
}

/** With site data blocked, touching localStorage throws SecurityError — and
 *  these run during module init, where a throw is a white screen. */
function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export const THEME_KEY = 'harness.theme'
export const FONT_KEY = 'harness.font'
export const CODE_FONT_KEY = 'harness.codeFont'
export const FONT_SIZE_KEY = 'harness.fontSize'
export const DEFAULT_FONT_SIZE_PX = 14.5
export const DEFAULT_FONT_PRESET: FontPreset = 'inter'
export const MIN_FONT_SIZE_PX = 10
export const MAX_FONT_SIZE_PX = 24
export const ACCENT_KEY = 'harness.accent'
export const BACKDROP_KEY = 'harness.backdrop'
export const DARK_THEME_QUERY = '(prefers-color-scheme: dark)'
const LOCAL_FONT_PREFIX = 'local:'
const MAX_LOCAL_FONT_FAMILY_LENGTH = 256
const FONT_PRESETS = new Set<FontPreset>([
  'geist',
  'inter',
  'system',
  'humanist',
  'rounded',
  'serif',
  'mono',
])
const CODE_FONT_PRESETS = new Set<CodeFontPreset>(['geist-mono', 'system-mono'])

export function readThemePreference(): ThemePreference {
  const stored = readStored(THEME_KEY)
  return stored === 'dark' || stored === 'light' || stored === 'system' ? stored : 'system'
}

export function readSystemTheme(): ThemeColorScheme {
  return (globalThis.matchMedia?.(DARK_THEME_QUERY).matches ?? true) ? 'dark' : 'light'
}

export function resolveTheme(preference: ThemePreference): Theme {
  return preference === 'system' ? readSystemTheme() : preference
}

export function colorSchemeForTheme(theme: Theme): ThemeColorScheme {
  return theme === 'light' ? 'light' : 'dark'
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
  document.documentElement.classList.toggle('dark', colorSchemeForTheme(theme) === 'dark')
}

export function readFontPreference(theme?: Theme): FontPreference {
  const stored = readAppearanceValue(FONT_KEY, theme)
  if (FONT_PRESETS.has(stored as FontPreset)) return stored as FontPreset
  if (stored?.startsWith(LOCAL_FONT_PREFIX)) {
    return fontPreferenceForFamily(stored.slice(LOCAL_FONT_PREFIX.length)) ?? 'system'
  }
  // Nothing chosen yet: Inter, which ships with the app. A stored value that
  // is no longer valid still falls back to the system font.
  return stored === null ? DEFAULT_FONT_PRESET : 'system'
}

export function fontPreferenceForFamily(family: string): LocalFontPreference | undefined {
  const normalized = family.trim()
  if (
    normalized.length === 0 ||
    normalized.length > MAX_LOCAL_FONT_FAMILY_LENGTH ||
    /\p{Cc}/u.test(normalized)
  ) {
    return undefined
  }
  return `${LOCAL_FONT_PREFIX}${normalized}`
}

export function fontFamilyFromPreference(
  font: FontPreference | CodeFontPreference,
): string | undefined {
  if (!font.startsWith(LOCAL_FONT_PREFIX)) return undefined
  const family = font.slice(LOCAL_FONT_PREFIX.length)
  return fontPreferenceForFamily(family)?.slice(LOCAL_FONT_PREFIX.length)
}

/** The CSS font-family a preference sets, for type that shows a font other than the app's own. */
export function fontFamilyStack(font: FontPreference): string {
  const localFamily = fontFamilyFromPreference(font)
  if (localFamily) return `${JSON.stringify(localFamily)}, system-ui, sans-serif`
  if (font === 'system' || !FONT_PRESETS.has(font as FontPreset)) return 'var(--font-system)'
  return `var(--font-${font})`
}

export function applyFontPreference(font: FontPreference): void {
  const root = document.documentElement
  const localFamily = fontFamilyFromPreference(font)
  root.dataset.font = localFamily ? 'local' : font
  if (localFamily) {
    root.style.setProperty('--font-ui', fontFamilyStack(font))
  } else {
    root.style.removeProperty('--font-ui')
  }
}

export function readCodeFontPreference(): CodeFontPreference {
  const stored = readStored(CODE_FONT_KEY)
  if (CODE_FONT_PRESETS.has(stored as CodeFontPreset)) return stored as CodeFontPreset
  if (stored?.startsWith(LOCAL_FONT_PREFIX)) {
    return fontPreferenceForFamily(stored.slice(LOCAL_FONT_PREFIX.length)) ?? 'geist-mono'
  }
  return 'geist-mono'
}

export function codeFontFamilyStack(font: CodeFontPreference): string {
  const localFamily = fontFamilyFromPreference(font)
  if (localFamily) return `${JSON.stringify(localFamily)}, ui-monospace, monospace`
  if (font === 'system-mono') return 'var(--font-mono-system)'
  return 'var(--font-mono-default)'
}

export function applyCodeFontPreference(font: CodeFontPreference): void {
  const root = document.documentElement
  const localFamily = fontFamilyFromPreference(font)
  root.dataset.codeFont = localFamily ? 'local' : font
  if (localFamily) {
    root.style.setProperty('--font-mono', codeFontFamilyStack(font))
  } else {
    root.style.removeProperty('--font-mono')
  }
}

export function normalizeFontSizePx(raw: number | string | null | undefined): number | undefined {
  if (raw === null || raw === undefined) return undefined
  const value =
    typeof raw === 'number'
      ? raw
      : (() => {
          const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(?:px)?$/i)
          return match ? Number(match[1]) : Number.NaN
        })()
  if (!Number.isFinite(value)) return undefined
  const clamped = Math.min(MAX_FONT_SIZE_PX, Math.max(MIN_FONT_SIZE_PX, value))
  return Math.round(clamped * 10) / 10
}

export function readFontSizePreference(): FontSizePreference {
  return normalizeFontSizePx(readStored(FONT_SIZE_KEY)) ?? DEFAULT_FONT_SIZE_PX
}

export function applyFontSizePreference(fontSize: FontSizePreference): void {
  const root = document.documentElement
  const normalized = normalizeFontSizePx(fontSize) ?? DEFAULT_FONT_SIZE_PX
  if (normalized === DEFAULT_FONT_SIZE_PX) {
    root.dataset.fontSize = 'default'
    root.style.removeProperty('--font-size-scale')
  } else {
    root.dataset.fontSize = 'custom'
    root.style.setProperty('--font-size-scale', String(normalized / DEFAULT_FONT_SIZE_PX))
  }
}

export function readAccentPreference(theme?: Theme): AccentPreference {
  const stored = readAppearanceValue(ACCENT_KEY, theme)
  const custom = stored?.startsWith('#') ? normalizeHexColor(stored) : undefined
  if (custom) return custom
  return stored === 'ocean' ||
    stored === 'forest' ||
    stored === 'sunset' ||
    stored === 'amber' ||
    stored === 'rose' ||
    stored === 'lavender'
    ? stored
    : 'neutral'
}

export function applyAccentPreference(accent: AccentPreference): void {
  const root = document.documentElement
  const custom = normalizeHexColor(accent)
  root.dataset.accent = custom ? 'custom' : accent
  if (custom) root.style.setProperty('--custom-accent', custom)
  else root.style.removeProperty('--custom-accent')
}

export function readBackdropPreference(theme?: Theme): BackdropPreference {
  const stored = readAppearanceValue(BACKDROP_KEY, theme)
  const custom = stored?.startsWith('#') ? normalizeHexColor(stored) : undefined
  if (custom) return custom
  return stored === 'slate' ||
    stored === 'mocha' ||
    stored === 'forest' ||
    stored === 'midnight' ||
    stored === 'plum'
    ? stored
    : 'default'
}

export function applyBackdropPreference(backdrop: BackdropPreference): void {
  const root = document.documentElement
  const custom = normalizeHexColor(backdrop)
  root.dataset.backdrop = custom ? 'custom' : backdrop
  if (custom) root.style.setProperty('--custom-backdrop', custom)
  else root.style.removeProperty('--custom-backdrop')
}

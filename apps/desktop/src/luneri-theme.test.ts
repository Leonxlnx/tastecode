import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  loadUiTheme,
  parseUiThemeReport,
  saveUiTheme,
  uiThemeSource,
  uiWindowBackground,
  withReport,
} from './luneri-theme.js'
import { LUNERI_BACKGROUND } from './luneri-window.js'

const dirs: string[] = []
const tempFile = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-theme-'))
  dirs.push(dir)
  return path.join(dir, 'ui-theme.json')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('with nothing kept', () => {
  it('is light: the native theme and the window colour stay as before', () => {
    expect(uiThemeSource(undefined)).toBe('light')
    expect(uiWindowBackground(undefined, true)).toBe(LUNERI_BACKGROUND)
    expect(uiWindowBackground(undefined, false)).toBe(LUNERI_BACKGROUND)
  })
})

describe('parseUiThemeReport', () => {
  it('takes a full report and lower-cases the colour', () => {
    expect(
      parseUiThemeReport({ preference: 'system', theme: 'dark', background: '#10101A' }),
    ).toEqual({ preference: 'system', theme: 'dark', background: '#10101a' })
  })

  it('refuses anything else', () => {
    for (const bad of [
      null,
      'dark',
      { preference: 'dim', theme: 'dark', background: '#000000' },
      { preference: 'dark', theme: 'system', background: '#000000' },
      { preference: 'dark', theme: 'dark', background: 'red' },
      { preference: 'dark', theme: 'dark', background: '#00000080' },
      { preference: 'dark', theme: 'dark', background: 'url(x)' },
    ]) {
      expect(() => parseUiThemeReport(bad)).toThrow()
    }
  })
})

describe('the window colour', () => {
  it('is the frame colour last painted in the theme the window opens in', () => {
    let kept = withReport(undefined, { preference: 'light', theme: 'light', background: '#f3f4f6' })
    kept = withReport(kept, { preference: 'dark', theme: 'dark', background: '#18181a' })
    expect(uiThemeSource(kept)).toBe('dark')
    expect(uiWindowBackground(kept, false)).toBe('#18181a')
    kept = withReport(kept, { preference: 'system', theme: 'dark', background: '#18181a' })
    expect(uiWindowBackground(kept, true)).toBe('#18181a')
    expect(uiWindowBackground(kept, false)).toBe('#f3f4f6')
  })

  it('falls back to the light frame for a theme never painted', () => {
    const kept = withReport(undefined, {
      preference: 'system',
      theme: 'light',
      background: '#f3f4f6',
    })
    expect(uiWindowBackground(kept, true)).toBe(LUNERI_BACKGROUND)
  })
})

describe('the kept file', () => {
  it('round-trips', () => {
    const file = tempFile()
    const kept = withReport(undefined, { preference: 'dark', theme: 'dark', background: '#18181a' })
    saveUiTheme(file, kept)
    expect(loadUiTheme(file)).toEqual(kept)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(kept)
  })

  it('reads as nothing when missing, broken or wrong, and drops bad colours', () => {
    const file = tempFile()
    expect(loadUiTheme(file)).toBeUndefined()
    writeFileSync(file, '{not json')
    expect(loadUiTheme(file)).toBeUndefined()
    writeFileSync(file, JSON.stringify({ preference: 'dim' }))
    expect(loadUiTheme(file)).toBeUndefined()
    writeFileSync(
      file,
      JSON.stringify({ preference: 'dark', backgrounds: { dark: 'red', light: '#F3F4F6' } }),
    )
    expect(loadUiTheme(file)).toEqual({ preference: 'dark', backgrounds: { light: '#f3f4f6' } })
  })
})

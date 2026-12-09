// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetThemeForTests, startTheme, THEME_KEY } from './theme'
import { ThemeSetting } from './ThemeSetting'

// Settings' heading only: the whole Settings page is not needed here.
vi.mock('../../Settings', () => ({ Heading: ({ title }: { title: string }) => <h2>{title}</h2> }))

beforeEach(() => {
  localStorage.clear()
  resetThemeForTests()
  document.documentElement.dataset['theme'] = 'light'
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  startTheme()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ThemeSetting', () => {
  it('offers the three choices with light picked when nothing was chosen', () => {
    render(<ThemeSetting />)
    const radios = screen.getAllByRole('radio')
    expect(radios.map((one) => one.textContent)).toEqual([
      expect.stringContaining('Light'),
      expect.stringContaining('Dark'),
      expect.stringContaining('System'),
    ])
    expect(radios.map((one) => one.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ])
  })

  it('chooses, keeps and applies a theme', () => {
    render(<ThemeSetting />)
    fireEvent.click(screen.getAllByRole('radio')[1]!)
    expect(localStorage.getItem(THEME_KEY)).toBe('dark')
    expect(document.documentElement.dataset['theme']).toBe('dark')
    expect(screen.getAllByRole('radio')[1]!.getAttribute('aria-checked')).toBe('true')
  })
})

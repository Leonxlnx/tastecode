// @vitest-environment happy-dom
import type { Theme } from '@harness/contracts'
import { readTheme } from '@harness/themes'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const line = vi.hoisted(() => ({ listeners: new Set<(message: never) => void>() }))
vi.mock('../../host', () => ({
  host: {
    engine: true,
    send: () => undefined,
    on: (listener: (message: never) => void) => {
      line.listeners.add(listener)
      return () => line.listeners.delete(listener)
    },
  },
  request: vi.fn(),
}))
vi.mock('../../Settings', () => ({
  Heading: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Toggle: ({ label }: { label: string }) => <button data-switch="">{label}</button>,
  Segments: ({
    label,
    value,
    options,
    onChange,
  }: {
    label: string
    value: string
    options: { id: string; label: string }[]
    onChange: (id: string) => void
  }) => (
    <div data-group={label} data-value={value}>
      {options.map((one) => (
        <button key={one.id} data-option={one.id} onClick={() => onChange(one.id)}>
          {one.label}
        </button>
      ))}
    </div>
  ),
}))
vi.mock('../../pages/SwapText', () => ({ SwapText: ({ text }: { text: string }) => <>{text}</> }))
vi.mock('./Backdrop', () => ({ Backdrop: () => null }))
vi.mock('./PictureBackdrop', () => ({ PictureBackdrop: () => null, usePictureUrl: () => null }))
vi.mock('./GroundCues', () => ({ GroundCues: () => null }))
vi.mock('./SceneBackdrop', () => ({ SceneBackdrop: () => <div data-drawn="own" /> }))
vi.mock('../themes/ThemeBackdrop', () => ({ ThemeBackdrop: () => <div data-drawn="theme" /> }))
import { setThemeChoice, startTheme } from '../../theme'
import { chooseTheme, startThemes, wallpaperFound } from '../themes/store'
import { Appearance } from './Appearance'
import { HomeBackdrop } from './home'

const withWallpaper = (id: string, name: string): Theme =>
  readTheme(
    {
      id,
      file: 'theme.json',
      source: JSON.stringify({
        name,
        look: 'dark',
        base: '#101418',
        text: '#dfe6ee',
        accent: '#79b8ff',
        wallpaper: {
          program: 'rain.glsl',
          still: '#0b0d10',
          sliders: { rain: { label: 'Rain', min: 0, max: 2, step: 0.5, value: 1 } },
        },
      }),
      programs: { 'rain.glsl': 'vec3 paint(vec2 uv, vec2 px, float t) { return base * rain; }' },
      pictures: [],
      problems: [],
    },
    '1',
  )
const rain = withWallpaper('rain', 'Rain')
const mist = withWallpaper('mist', 'Mist')

let page: HTMLDivElement
let root: Root
const drawn = () => page.querySelector('[data-drawn]')?.getAttribute('data-drawn')
const tiles = () => [
  ...page.querySelectorAll<HTMLElement>('[role=radiogroup][aria-label=Background] [role=radio]'),
]
const chosen = () => tiles().find((one) => one.getAttribute('aria-checked') === 'true')?.textContent
const options = () => tiles().map((one) => one.textContent)
const press = (option: string) =>
  act(async () =>
    tiles()
      .find((one) => one.textContent === option)
      ?.click(),
  )

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  startTheme()
  setThemeChoice('dark')
  startThemes()
  for (const listener of line.listeners)
    listener({
      type: 'themes.state',
      themes: { known: true, available: true, list: [rain, mist] },
    } as never)
})
beforeEach(async () => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  await act(async () =>
    root.render(
      <>
        <HomeBackdrop />
        <Appearance />
      </>,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
})

describe('the background under a theme', () => {
  it('is the person’s own while the theme brings none, with nothing new to choose', () => {
    expect(drawn()).toBe('own')
    expect(options()).toEqual([
      'Dunes',
      'Horizon',
      'Clouds',
      'Syntax',
      'Gradient',
      'Pattern',
      'Picture',
      'Off',
    ])
  })

  it('is the theme’s wallpaper once one is used, until the person takes their own', async () => {
    await act(async () => void (await chooseTheme('rain')))
    expect(drawn()).toBe('theme')
    expect(chosen()).toBe('Theme')
    expect(options()[0]).toBe('Theme')
    await press('Dunes')
    expect(drawn()).toBe('own')
    expect(chosen()).toBe('Dunes')
    await press('Theme')
    expect(drawn()).toBe('theme')
  })

  it('is each theme’s own choice: one theme’s wallpaper leaves the other’s as it was', async () => {
    await press('pattern')
    await act(async () => void (await chooseTheme('mist')))
    expect(chosen()).toBe('theme')
    await press('off')
    expect(drawn()).toBeUndefined()
    await press('theme')
    expect(drawn()).toBe('theme')
    // Off was taken back under Mist; under Rain it was never chosen.
    await act(async () => void (await chooseTheme('rain')))
    expect(chosen()).not.toBe('theme')
    expect(chosen()).not.toBe('gradient')
    await press('theme')
  })

  it('comes with the theme though the background was off under one without a wallpaper', async () => {
    await act(async () => void (await chooseTheme('syntax')))
    await press('off')
    expect(drawn()).toBeUndefined()
    await act(async () => void (await chooseTheme('rain')))
    expect(drawn()).toBe('theme')
    expect(chosen()).toBe('theme')
  })

  it('has the numbers its program lets people move', async () => {
    const slider = page.querySelector<HTMLInputElement>('input[type=range]')!
    expect([slider.ariaLabel ?? slider.getAttribute('aria-label'), slider.min, slider.max]).toEqual(
      ['Rain', '0', '2'],
    )
    expect(slider.value).toBe('1')
    expect(page.querySelector('.yl-bg__value')?.textContent).toBe('50 %')
    const move = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          slider,
          value,
        )
        slider.dispatchEvent(new Event('input', { bubbles: true }))
      })
    await move('2')
    expect(slider.value).toBe('2')
    // A double click takes it back to where the theme has it.
    await act(async () => void slider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(slider.value).toBe('1')
  })

  it('moves and stands behind chats by the same two switches as any other background', () => {
    const labels = [...page.querySelectorAll('[data-switch]')].map((one) => one.textContent)
    expect(labels).toEqual(['Motion', 'Behind chats'])
  })

  it('says in a sentence when it is not drawn', async () => {
    expect(page.querySelector('.yl-bg__hint')).toBeNull()
    await act(async () =>
      wallpaperFound(rain, [
        { file: 'rain.glsl', key: 'line 3', reason: '"nope": undeclared', kind: 'error' },
      ]),
    )
    expect(page.textContent).toContain('has a mistake in it')
    expect(page.textContent).not.toContain('undeclared')
  })
})

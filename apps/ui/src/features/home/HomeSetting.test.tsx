// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../Settings', () => ({
  Heading: ({ title, children }: { title: string; children?: ReactNode }) => (
    <h3>
      {title}
      {children}
    </h3>
  ),
}))

import { setBackdrop } from '../backdrop/config'
import { setHomeLook, setHomePalette } from './config'
import { HomeSetting } from './HomeSetting'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let page: HTMLDivElement
let root: Root

beforeEach(async () => {
  setHomeLook('bands')
  setHomePalette('logo')
  setBackdrop({ source: 'bands' })
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  await act(async () => root.render(<HomeSetting />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
})

const group = (label: string) => page.querySelector(`[role="radiogroup"][aria-label="${label}"]`)
const tiles = (label = 'New chat page') => [
  ...(group(label)?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []),
]
const chosen = (label?: string) =>
  tiles(label).find((one) => one.getAttribute('aria-checked') === 'true')?.textContent

describe('Settings › Appearance › New chat page', () => {
  it('has two choices, the chats first, and keeps what is chosen', async () => {
    expect(tiles().map((one) => one.textContent)).toEqual(['Colour bands', 'Quiet'])
    expect(chosen()).toBe('Colour bands')
    await act(async () => tiles()[1]!.click())
    expect(chosen()).toBe('Quiet')
    expect(localStorage.getItem('yolren.home')).toBe('quiet')
  })

  it('is one stop for Tab, and the arrow keys choose', async () => {
    expect(tiles().map((one) => one.tabIndex)).toEqual([0, -1])
    tiles()[0]!.focus()
    await act(async () =>
      tiles()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
    )
    expect(chosen()).toBe('Quiet')
    expect(document.activeElement).toBe(tiles()[1])
  })

  it('offers the page’s colours, which the whole window then wears', async () => {
    expect(tiles('Colours').map((one) => one.textContent)).toEqual([
      'Default',
      'Ocean',
      'Forest',
      'Sunset',
      'Amber',
      'Rose',
      'Lavender',
    ])
    expect(chosen('Colours')).toBe('Default')
    await act(async () => tiles('Colours')[2]!.click())
    expect(chosen('Colours')).toBe('Forest')
    expect(document.documentElement.dataset['home']).toBe('forest')
    expect(localStorage.getItem('yolren.home.palette')).toBe('forest')
  })

  it('offers them only where they show: not for a wallpaper behind Quiet', async () => {
    await act(async () => {
      setHomeLook('quiet')
      setBackdrop({ source: 'gradient' })
    })
    expect(group('Colours')).toBeNull()
    await act(async () => setBackdrop({ source: 'bands' }))
    expect(group('Colours')).not.toBeNull()
  })
})

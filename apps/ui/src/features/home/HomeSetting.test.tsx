// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { setBackdrop } from '../backdrop/config'
import { setHomeLook } from './config'
import { HomeSetting } from './HomeSetting'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let page: HTMLDivElement
let root: Root

beforeEach(async () => {
  setHomeLook('bands')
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
})

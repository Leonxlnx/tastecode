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

import { setHomeLook } from './config'
import { HomeSetting } from './HomeSetting'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let page: HTMLDivElement
let root: Root

beforeEach(async () => {
  setHomeLook('bands')
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  await act(async () => root.render(<HomeSetting />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
})

const tiles = () => [...page.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
const chosen = () => tiles().find((one) => one.getAttribute('aria-checked') === 'true')?.textContent

describe('Settings › Appearance › New chat page', () => {
  it('has two choices, the chats first, and keeps what is chosen', async () => {
    expect(tiles().map((one) => one.textContent)).toEqual(['Your chats', 'Quiet'])
    expect(chosen()).toBe('Your chats')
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

// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BUILT_IN_THEME_ID } from '@harness/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeBackdrop, switchBackdrop } from '../backdrop/store'
import { startGlass } from '../glass/store'
import { chooseTheme } from '../themes'
import { Mini } from './Mini'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() =>
    root.render(
      <>
        <Mini look="light" page="chat" width={300} />
        <Mini look="dark" page="chat" width={300} />
      </>,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

it('has a theme’s colours as soon as it is chosen, in the look it is chosen for', async () => {
  const ground = (look: string) =>
    page
      .querySelector<HTMLElement>(`[data-theme-of="${look}"] .f-mini__window`)!
      .style.getPropertyValue('--m-ground')
  const [light, dark] = [ground('light'), ground('dark')]
  const choose = (id: string) =>
    act(async () => {
      await chooseTheme(id, { look: 'light' })
    })
  await choose('pines')
  expect(ground('light')).not.toBe(light)
  expect(ground('dark')).toBe(dark)
  await choose(BUILT_IN_THEME_ID)
  expect(ground('light')).toBe(light)
})

it('has the clouds of its own look, and the glass, as soon as they are switched on', async () => {
  const source = (look: string) =>
    page.querySelector(`[data-theme-of="${look}"] .f-mini__ground img`)?.getAttribute('src')
  expect(source('light')).toBeUndefined()
  vi.stubGlobal('yolren', {
    zoom: { get: () => 1 },
    glass: { state: async () => ({ on: true, can: 'yes' }), onChange: () => {} },
  })
  await act(async () => startGlass())
  // In a chat there is what is behind the window, seen through the sidebar alone.
  const style = (look: string) =>
    page.querySelector<HTMLElement>(`[data-theme-of="${look}"] .f-mini__window`)!.style
  expect(source('dark')).toMatch(/^data:image\/webp/)
  expect(style('dark').getPropertyValue('--bd-chat')).toBe('rgb(19 19 19)')
  act(() => {
    switchBackdrop(true)
    root.render(<Mini look="light" page="home" width={300} />)
  })
  expect(source('light')).toBe('./backdrop/clouds-light.webp')
  act(() => removeBackdrop())
  vi.unstubAllGlobals()
})

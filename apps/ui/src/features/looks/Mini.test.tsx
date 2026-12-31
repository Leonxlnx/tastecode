// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BUILT_IN_THEME_ID } from '@harness/contracts'
import { afterEach, beforeEach, expect, it } from 'vitest'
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

// @vitest-environment happy-dom
import type { Theme } from '@harness/contracts'
import { readTheme } from '@harness/themes'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const kept = vi.hoisted(() => ({ themes: [] as Theme[], current: undefined as Theme | undefined }))
vi.mock('./index', () => ({
  chooseTheme: async () => {},
  useShownLook: () => 'dark',
  useCurrentTheme: () => kept.current,
  useThemes: () => ({ known: true, available: true, themes: kept.themes }),
}))
// Settings' own pieces, plain: what is checked here is what the section says.
vi.mock('../../Settings', () => ({
  Heading: ({ title, children }: { title: string; children?: ReactNode }) => (
    <h2>
      {title}
      {children}
    </h2>
  ),
}))
const { ThemePicker } = await import('./ThemePicker')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const theme = (id: string, source: string, file = 'theme.json') =>
  readTheme({ id, file, source, programs: {}, pictures: [] }, '1')
const RAIN = { name: 'Rain', look: 'dark', base: '#101418', text: '#dfe6ee', accent: '#79b8ff' }
const rain = theme('rain', JSON.stringify(RAIN))

let box: HTMLElement
let root: Root
beforeEach(() => {
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})
const said = async (current: Theme, themes: Theme[]) => {
  Object.assign(kept, { current, themes })
  await act(async () => root.render(<ThemePicker />))
  // With nothing wrong its line says what the row is for.
  const line = box.querySelector('.yl-set__about')?.textContent
  return line?.startsWith('Used in') ? undefined : line
}

it('says which theme file cannot be read, as the menu leaves that theme out', async () => {
  const night = theme('night', '{\n  "name": "Night",\n  "look" "dark"\n}')
  expect(await said(rain, [rain, night])).toMatch(
    /^“Night” cannot be read: .+ \(line 3 of theme\.json\)\.$/,
  )
  // Most themes are one file, named after them.
  const alone = theme('night', '{ "name": "Night"', 'night.json')
  expect(await said(rain, [rain, alone])).toContain('“Night” cannot be read')
})

it('says what the chosen theme’s file has wrong, and nothing about one that is right', async () => {
  const wrong = theme('rain', JSON.stringify({ ...RAIN, accent: 'bluish' }))
  expect(await said(wrong, [wrong])).toContain('“bluish” is not a colour')
  // A colour that was only moved until it reads is no mistake.
  const moved = theme('rain', JSON.stringify({ ...RAIN, text: '#30343a' }))
  expect(await said(moved, [moved])).toBeUndefined()
  expect(await said(rain, [rain])).toBeUndefined()
})

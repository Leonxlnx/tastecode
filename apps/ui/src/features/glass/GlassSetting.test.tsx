// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WindowGlass } from '@yolren/contracts'

vi.mock('../../host', () => ({ host: { available: false, send: () => {}, on: () => () => {} } }))
vi.mock('../../Settings', () => ({
  Toggle: (p: { label: string; info?: string; on: boolean; onChange: (on: boolean) => void }) => (
    <button role="switch" aria-checked={p.on} title={p.info} onClick={() => p.onChange(!p.on)}>
      {p.label}
    </button>
  ),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { GlassSetting } = await import('./GlassSetting')
const { startGlass } = await import('./store')

let root: Root
let page: HTMLElement
const changed = vi.fn()
const show = async (glass: WindowGlass, covered = false) => {
  let now = glass
  vi.stubGlobal('yolren', {
    glass: {
      state: async () => now,
      set: async (on: boolean) => (now = { ...now, on }),
      onChange: () => {},
    },
  })
  await act(async () => {
    startGlass()
    root.render(<GlassSetting covered={covered} onChange={changed} />)
  })
}
const toggle = () => page.querySelector<HTMLButtonElement>('[role="switch"]')
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
  vi.unstubAllGlobals()
})

it('is not offered where the system draws no such window', async () => {
  await show({ on: false, can: 'no' })
  expect(page.innerHTML).toBe('')
})

it('says in one line what keeps it away: no transparency, or high contrast', async () => {
  await show({ on: true, can: 'off' })
  expect(toggle()).toBeNull()
  // The shell gives one answer for both, so the line has to be true for both.
  expect(page.textContent).toMatch(/transparency on and high contrast off/)
})

it('is off at first, changes the window at a press, and says when a picture covers it', async () => {
  await show({ on: false, can: 'yes' }, true)
  expect(toggle()!.getAttribute('aria-checked')).toBe('false')
  expect(toggle()!.title).toContain('shines through')
  await act(async () => toggle()!.click())
  expect(toggle()!.getAttribute('aria-checked')).toBe('true')
  expect(document.documentElement.dataset['glass']).toBe('')
  expect(toggle()!.title).toContain('Covered')
  expect(changed).toHaveBeenCalledTimes(1)
})

// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

// The app's own order: the sidebar and the palette ask for Usage before Settings is loaded.
it('lists Usage in Settings when the Usage page was loaded first', async () => {
  const { usageAvailable } = await import('./Usage')
  const { Settings } = await import('../Settings')
  expect(usageAvailable).toBe(true)
  const page = document.createElement('div')
  document.body.append(page)
  const root = createRoot(page)
  act(() => root.render(<Settings section="agents" onClose={() => {}} />))
  const names = [...page.querySelectorAll('.f-set__page')].map((one) => one.textContent)
  expect(names).toContain('Usage')
  act(() => root.unmount())
})

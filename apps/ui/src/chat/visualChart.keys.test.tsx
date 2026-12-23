// @vitest-environment happy-dom
// Escape in a chart lets go of the picked column; only an Escape with nothing picked is left to
// the chat around it, where it stops the agent.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { LineChart } from './visualChart'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

it('spends the Escape that puts a picked column down, and no other', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <LineChart labels={['Mon', 'Tue', 'Wed']} series={[{ name: 'Runs', values: [1, 2, 3] }]} />,
    ),
  )
  const press = async (key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    await act(async () => {
      host.querySelector('.yl-vis__chart')!.dispatchEvent(event)
    })
    return event.defaultPrevented
  }
  await press('ArrowRight')
  expect(host.querySelector('.yl-vis__readout')).not.toBeNull()
  expect(await press('Escape')).toBe(true)
  expect(host.querySelector('.yl-vis__readout')).toBeNull()
  expect(await press('Escape')).toBe(false)
  await act(async () => root.unmount())
})

// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const line = vi.hoisted(() => ({
  state: 'open' as string | null,
  failed: null as null | { kind: 'port-taken'; port: number },
  retried: 0,
}))
vi.mock('../features/sidebar/store', () => ({ useEngineState: () => line.state }))
vi.mock('../features/sidebar/server-start', () => ({
  useServerStartFailure: () => line.failed,
  startFailureText: (failed: { port: number }) => `Port ${failed.port} is in use.`,
  retryServer: () => {
    line.retried += 1
  },
}))

const { Looking, LOOKING } = await import('./Looking')
const { CONNECTING } = await import('../features/sidebar/ConnectionLine')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
beforeEach(() => {
  line.state = 'open'
  line.failed = null
  line.retried = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const shown = () => {
  act(() => root.render(<Looking />))
  return page.textContent
}

// The agents come from the server: one never reached left "Looking for your agents…" for good.
describe('Settings: while the agents are not known', () => {
  it('looks for them while the line to the server is open', () => {
    expect(shown()).toBe(LOOKING)
  })

  it('says the server is not reached yet while it is still dialled', () => {
    line.state = 'connecting'
    expect(shown()).toBe(CONNECTING)
  })

  it('says why this window’s server did not start, with Try again', () => {
    line.state = 'connecting'
    line.failed = { kind: 'port-taken', port: 5250 }
    expect(shown()).toContain('Port 5250 is in use.')
    act(() => page.querySelector('button')!.click())
    expect(line.retried).toBe(1)
  })
})

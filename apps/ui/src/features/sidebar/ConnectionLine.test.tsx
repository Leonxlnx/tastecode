// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerStartFailure } from '../../engine/lib/server-bridge'

/** What the desktop says about this window's server, and the engine's state. */
const desktop = {
  failure: null as ServerStartFailure | null,
  listener: null as ((failure: ServerStartFailure | null) => void) | null,
  retries: 0,
}
const engine = { state: 'connecting' as string }

vi.mock('../../engine/lib/server-bridge', () => ({
  watchOwnServerFailure: (listener: (failure: ServerStartFailure | null) => void) => {
    desktop.listener = listener
    listener(desktop.failure)
    return () => {}
  },
  retryOwnServer: async () => {
    desktop.retries += 1
    return true
  },
}))
vi.mock('./store', () => ({
  useEngineState: () => engine.state,
  useNotice: () => null,
  doneNotice: () => {},
}))
vi.mock('../../icons', () => ({ RunningIcon: () => null }))

const { ConnectionLine, CONNECTING } = await import('./ConnectionLine')
const { PRODUCT_NAME } = await import('../../product')

let root: Root
let place: HTMLDivElement
const text = () => place.querySelector('.f-sidebar-line__text')?.textContent ?? ''
const draw = () => act(async () => root.render(<ConnectionLine />))
const say = (failure: ServerStartFailure | null) => act(async () => desktop.listener?.(failure))

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  engine.state = 'connecting'
  desktop.failure = null
  desktop.retries = 0
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
  vi.useRealTimers()
})

describe('the sidebar line when the window’s server could not start', () => {
  it('says the port is in use, in place of Connecting, with Retry', async () => {
    await draw()
    await act(async () => vi.advanceTimersByTime(1500))
    expect(text()).toBe(CONNECTING)
    await say({ kind: 'port-taken', port: 4311 })
    expect(text()).toBe(
      `Port 4311 is in use by another program, so ${PRODUCT_NAME} can’t start its server. Close that program, then press Retry. Retry`,
    )
    await act(async () => place.querySelector('button')!.click())
    expect(desktop.retries).toBe(1)
  })

  it('shows the server’s own reason for any other failed start', async () => {
    await draw()
    await say({ kind: 'failed', reason: 'Error: Cannot open the database: EPERM' })
    expect(text()).toBe(
      `${PRODUCT_NAME}’s server couldn’t start: Error: Cannot open the database: EPERM Retry`,
    )
  })

  it('says why, with Retry, once a server that starts keeps stopping', async () => {
    engine.state = 'reconnecting'
    await draw()
    await say({ kind: 'stopping', reason: 'it ran out of memory' })
    expect(text()).toBe(`${PRODUCT_NAME}’s server keeps stopping: it ran out of memory Retry`)
    await act(async () => place.querySelector('button')!.click())
    expect(desktop.retries).toBe(1)
  })

  it('goes once the server answers', async () => {
    await draw()
    await say({ kind: 'port-taken', port: 4311 })
    engine.state = 'open'
    await draw()
    expect(place.querySelector('.f-sidebar-foot')!.hasAttribute('data-open')).toBe(false)
  })
})

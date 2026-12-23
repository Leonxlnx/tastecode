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
const notices = { now: null as { text: string; n: number } | null }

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
  useNotice: () => notices.now,
  doneNotice: (n: number) => {
    if (notices.now?.n === n) notices.now = null
  },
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
  notices.now = null
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(async () => {
  await act(async () => root.unmount())
  place.remove()
  vi.useRealTimers()
})

describe('a notice', () => {
  const open = () => place.querySelector('.f-sidebar-foot')!.hasAttribute('data-open')
  const pass = async (ms: number) => {
    await act(async () => vi.advanceTimersByTime(ms))
    await draw()
  }

  it('from the start waits for the line to the server, and then has its whole time', async () => {
    notices.now = { text: 'Your last chat was not opened again.', n: 1 }
    await draw()
    expect(open()).toBe(false)
    await pass(6000)
    expect(text()).toBe(CONNECTING)
    engine.state = 'open'
    await draw()
    expect(open()).toBe(true)
    expect(text()).toBe('Your last chat was not opened again.')
    await pass(4000)
    expect(open()).toBe(true)
    await pass(300)
    expect(open()).toBe(false)
    expect(notices.now).toBeNull()
  })

  it('shows at once while the line is there', async () => {
    engine.state = 'open'
    notices.now = { text: 'The chat could not be deleted.', n: 2 }
    await draw()
    expect(text()).toBe('The chat could not be deleted.')
    await pass(4300)
    expect(open()).toBe(false)
  })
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

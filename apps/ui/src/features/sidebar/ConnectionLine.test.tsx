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
const notices = {
  now: null as { text: string; n: number; undo?: (byKeys: boolean) => void } | null,
}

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

describe('a notice of what you just did', () => {
  const undo = vi.fn()
  const open = () => place.querySelector('.f-sidebar-foot')!.hasAttribute('data-open')
  const button = () => place.querySelector<HTMLButtonElement>('.f-sidebar-line button')!
  const pass = async (ms: number) => {
    await act(async () => vi.advanceTimersByTime(ms))
    await draw()
  }
  const press = async (target: EventTarget, over: KeyboardEventInit = {}) => {
    const mac = navigator.userAgent.includes('Mac')
    const e = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: !mac,
      metaKey: mac,
      bubbles: true,
      cancelable: true,
      ...over,
    })
    await act(async () => void target.dispatchEvent(e))
    await draw()
    return e.defaultPrevented
  }

  beforeEach(async () => {
    undo.mockClear()
    engine.state = 'open'
    notices.now = { text: 'Chat archived', n: 7, undo }
    await draw()
  })

  it('stays about six seconds, and as long as the pointer or the focus is on it', async () => {
    await pass(5900)
    expect(open()).toBe(true)
    const line = place.querySelector('.f-sidebar-line')!
    await act(async () => void line.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
    await pass(20_000)
    expect(open()).toBe(true)
    await act(async () => button().focus())
    await act(async () => void line.dispatchEvent(new MouseEvent('pointerout', { bubbles: true })))
    await pass(20_000)
    expect(open()).toBe(true)
    await act(async () => button().blur())
    await pass(6100)
    expect(open()).toBe(false)
    expect(undo).not.toHaveBeenCalled()
  })

  it('is said to a screen reader by a region that was there before it', async () => {
    const region = place.querySelector('.yl-sr[role="status"]')!
    expect(region.textContent).toContain('Chat archived')
    expect(region.closest('[inert]')).toBeNull()
    await pass(6100)
    expect(region.isConnected).toBe(true)
    expect(region.textContent).toBe('')
  })

  it('takes it back once with its button, and goes', async () => {
    await act(async () => button().click())
    await draw()
    expect(undo).toHaveBeenCalledTimes(1)
    // A click without a pointer: the keyboard's.
    expect(undo).toHaveBeenCalledWith(true)
    expect(open()).toBe(false)
    expect(await press(document.body)).toBe(false)
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('takes it back with Ctrl or ⌘ Z, but leaves a text field its own', async () => {
    const field = document.createElement('textarea')
    const box = document.createElement('div')
    box.setAttribute('contenteditable', 'true')
    place.after(field, box)
    expect(await press(field)).toBe(false)
    expect(await press(box)).toBe(false)
    expect(await press(document.body, { shiftKey: true })).toBe(false)
    expect(undo).not.toHaveBeenCalled()
    expect(await press(document.body)).toBe(true)
    expect(undo).toHaveBeenCalledWith(false)
    expect(open()).toBe(false)
    field.remove()
    box.remove()
  })
})

describe('with the sidebar closed', () => {
  // The window, and in it the closed sidebar the line has its place in.
  let nd: HTMLDivElement
  const closed = (float: boolean) => act(async () => root.render(<ConnectionLine float={float} />))
  const said = () => nd.querySelector('[data-open] .f-sidebar-line__text')?.textContent ?? ''

  beforeEach(() => {
    nd = document.createElement('div')
    nd.className = 'nd'
    document.body.append(nd)
    place.inert = true
    nd.append(place)
  })
  afterEach(() => {
    nd.after(place)
    nd.remove()
  })

  it('is said over the page, not in the sidebar nobody sees', async () => {
    engine.state = 'gone'
    await closed(true)
    expect(said()).toContain(`${PRODUCT_NAME} has stopped`)
    expect(text()).toBe('')
    expect(nd.querySelector('.f-sidebar-line')!.closest('[inert]')).toBeNull()
    await closed(false)
    expect(text()).toContain(`${PRODUCT_NAME} has stopped`)
    expect(nd.querySelector('.f-sidebar-float')).toBeNull()
  })

  it('has the page make room for it while it is there: it lay over the first message', async () => {
    const tall = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(46)
    const room = () => nd.style.getPropertyValue('--yl-said-h')
    engine.state = 'gone'
    await closed(true)
    expect(room()).toBe('46px')
    await closed(false)
    expect(room()).toBe('')
    await closed(true)
    engine.state = 'open'
    await closed(true)
    expect(room()).toBe('')
    tall.mockRestore()
  })

  it('goes on with the same line as the sidebar closes: it neither waits nor starts over', async () => {
    await closed(false)
    await act(async () => vi.advanceTimersByTime(1500))
    expect(text()).toBe(CONNECTING)
    await closed(true)
    expect(said()).toBe(CONNECTING)
    engine.state = 'open'
    notices.now = { text: 'Chat archived', n: 11, undo: () => {} }
    await closed(true)
    await act(async () => vi.advanceTimersByTime(4000))
    await closed(false)
    expect(text()).toBe('Chat archived')
    await act(async () => vi.advanceTimersByTime(2100))
    expect(notices.now).toBeNull()
  })

  it('lets a notice go that was under the pointer or had the focus as the sidebar closed', async () => {
    engine.state = 'open'
    for (const [n, hold] of [
      [12, (at: Element) => at.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))],
      [13, (at: Element) => at.querySelector('button')!.focus()],
    ] as const) {
      notices.now = { text: 'Chat archived', n, undo: () => {} }
      place.inert = false
      await closed(false)
      await act(async () => void hold(place.querySelector('.f-sidebar-line')!))
      await act(async () => vi.advanceTimersByTime(20_000))
      expect(notices.now?.n).toBe(n)
      // Its place goes from under the pointer: nothing says that the pointer left it.
      await closed(true)
      await act(async () => vi.advanceTimersByTime(6100))
      expect(notices.now).toBeNull()
    }
  })

  it('is in the window from its first moment, in one that comes up with the sidebar closed', async () => {
    // The window and all in it are made in one go: it isn't in the document while they are drawn.
    await act(async () => root.unmount())
    place.remove()
    nd.remove()
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    engine.state = 'open'
    await act(async () =>
      root.render(
        <div className="nd">
          <ConnectionLine float />
        </div>,
      ),
    )
    const float = document.querySelector('.f-sidebar-float')!
    expect(float.parentElement?.className).toBe('nd')
    box.remove()
  })
})

describe('the sidebar line when the window’s server could not start', () => {
  it('says the port is in use, in place of Connecting, with Try again', async () => {
    await draw()
    await act(async () => vi.advanceTimersByTime(1500))
    expect(text()).toBe(CONNECTING)
    await say({ kind: 'port-taken', port: 4311 })
    expect(text()).toBe(
      `Another program is using port 4311, which ${PRODUCT_NAME} needs. Close that program, then try again. Try again`,
    )
    await act(async () => place.querySelector('button')!.click())
    expect(desktop.retries).toBe(1)
  })

  it('shows the server’s own reason for any other failed start', async () => {
    await draw()
    await say({ kind: 'failed', reason: 'Error: Cannot open the database: EPERM' })
    expect(text()).toBe(
      `${PRODUCT_NAME} couldn’t start: Error: Cannot open the database: EPERM Try again`,
    )
  })

  it('says why, with Try again, once a server that starts keeps stopping', async () => {
    engine.state = 'reconnecting'
    await draw()
    await say({ kind: 'stopping', reason: 'it ran out of memory' })
    expect(text()).toBe(`${PRODUCT_NAME} keeps stopping: it ran out of memory Try again`)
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

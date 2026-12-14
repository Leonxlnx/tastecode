// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DitherField, fieldRuns } from './DitherField'
import { FieldEngine } from './field'

// The worker is not here (no OffscreenCanvas): the same engine runs on the main thread, on a
// canvas that keeps nothing. What is checked is what the page tells it: whether it may run.
let reduced = false
beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('OffscreenCanvas', undefined)
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return reduced
    },
    addEventListener() {},
    removeEventListener() {},
  }))
  HTMLCanvasElement.prototype.getContext = (() => ({
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    putImageData() {},
  })) as unknown as HTMLCanvasElement['getContext']
})

let main: HTMLDivElement
let page: HTMLDivElement
let root: Root
let state: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  reduced = false
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  state = vi.spyOn(FieldEngine.prototype, 'setState')
  main = document.createElement('div')
  main.className = 'nd-main'
  page = document.createElement('div')
  main.append(page)
  document.body.append(main)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  main.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const mount = () => act(() => root.render(<DitherField variant="streaks" full />))
/** The last thing the field was told: [animate, may run]. */
const told = () => state.mock.calls.at(-1)
const settle = () => act(async () => void (await Promise.resolve()))

describe('when the backdrop may run', () => {
  it('runs only when shown, the window visible and in front, and its page not inert', () => {
    const on = { visible: true, hidden: false, parked: false, inert: false }
    expect(fieldRuns(on)).toBe(true)
    expect(fieldRuns({ ...on, visible: false })).toBe(false)
    expect(fieldRuns({ ...on, hidden: true })).toBe(false)
    expect(fieldRuns({ ...on, parked: true })).toBe(false)
    expect(fieldRuns({ ...on, inert: true })).toBe(false)
  })

  it('moves on a page in front, and holds still while that page tab is in the background', async () => {
    mount()
    expect(told()).toEqual([true, true])
    page.setAttribute('inert', '')
    await settle()
    expect(told()).toEqual([true, false])
    page.removeAttribute('inert')
    await settle()
    expect(told()).toEqual([true, true])
  })

  it('stops when the window loses focus (after a short grace) and goes on when it is back', () => {
    mount()
    act(() => void window.dispatchEvent(new Event('blur')))
    expect(told()).toEqual([true, true])
    act(() => void vi.advanceTimersByTime(400))
    expect(told()).toEqual([true, false])
    act(() => void window.dispatchEvent(new Event('focus')))
    expect(told()).toEqual([true, true])
  })

  it('stops while the window is hidden', () => {
    mount()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(told()).toEqual([true, false])
    hidden.mockReturnValue(false)
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(told()).toEqual([true, true])
  })

  it('is one still frame under reduced motion', () => {
    reduced = true
    mount()
    expect(told()).toEqual([false, true])
  })

  it('is one still frame when asked to be still', () => {
    act(() => root.render(<DitherField variant="tiles" still />))
    expect(told()).toEqual([false, true])
  })
})

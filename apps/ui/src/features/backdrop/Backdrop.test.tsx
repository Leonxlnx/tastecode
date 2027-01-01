// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../host', () => ({ host: { available: false, send: () => {}, on: () => () => {} } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { BackdropLayer } = await import('./Backdrop')
const { putPicture, removeOwn, setBackdrop, takeOut } = await import('./store')
const tone = { bright: 200, dark: 40, busy: 0.2, mean: [90, 90, 90] as const }
const ready = (width: number, height: number) => ({
  blob: new Blob(['x'], { type: 'image/webp' }),
  dataUrl: 'data:image/webp;base64,eA==',
  size: { width, height },
  tone,
  small: '',
  preview: new Blob(['x']),
  soft: false,
})

let root: Root
let page: HTMLElement
let maximized: ((now: boolean) => void) | undefined
const picture = () => page.querySelector<HTMLElement>('.yl-backdrop__picture')
const lies = () => {
  const { width, height, translate } = picture()!.style
  return { width, height, translate }
}
const resize = (width: number, height = 800) => {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
  act(() => void dispatchEvent(new Event('resize')))
}
beforeEach(() => {
  vi.stubGlobal('screen', { width: 1700, height: 1000 })
  vi.stubGlobal('yolren', {
    zoom: { get: () => 1 },
    frame: {
      onMaximized: (listener: (now: boolean) => void) => {
        maximized = listener
        return () => (maximized = undefined)
      },
    },
  })
  resize(1200)
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<BackdropLayer />))
})
afterEach(() => {
  act(() => {
    root.unmount()
    removeOwn()
    takeOut()
  })
  page.remove()
  vi.unstubAllGlobals()
})

it('has no layer at all without a picture', () => {
  expect(page.innerHTML).toBe('')
})

it('lies still while the window is pulled about, and is never drawn at another size', () => {
  act(() => putPicture(ready(3400, 2000)))
  const before = lies()
  expect(before).toEqual({ width: '1700px', height: '1000px', translate: '-250px -100px' })
  for (const width of [1190, 1100, 900, 640, 1000, 1300, 1450]) {
    resize(width)
    expect(lies()).toEqual(before)
  }
  // Only here would it end inside the window: it goes along with the window's edge.
  resize(1500)
  expect(lies()).toEqual({ ...before, translate: '-200px -100px' })
  // And it stays there on the way back.
  resize(1200)
  expect(lies()).toEqual({ ...before, translate: '-200px -100px' })
})

it('goes to the part that should stay in view when it is chosen, and when the window is maximised', async () => {
  act(() => putPicture(ready(3400, 2000)))
  act(() => setBackdrop({ focus: { x: 1, y: 0 } }))
  expect(lies().translate).toBe('-500px 0px')
  resize(1700, 1000)
  expect(lies().translate).toBe('0px 0px')
  resize(1200)
  expect(lies().translate).toBe('0px 0px')
  await act(async () => {
    maximized!(true)
    await new Promise((done) => requestAnimationFrame(done))
  })
  expect(lies().translate).toBe('-500px 0px')
})

it('fades another picture in over the one before, and then has only that', () => {
  act(() => putPicture(ready(3400, 2000)))
  act(() => putPicture(ready(1700, 1700)))
  const drawn = () => [...page.querySelectorAll('img')]
  expect(drawn().map((one) => one.dataset['first'] !== undefined)).toEqual([true, false])
  act(() => void drawn()[1]!.dispatchEvent(new Event('animationend', { bubbles: true })))
  expect(drawn()).toHaveLength(1)
})

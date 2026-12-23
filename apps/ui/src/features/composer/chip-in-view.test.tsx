// @vitest-environment happy-dom
// A file put into a long prompt lands below what the box shows of it, and only typing makes the
// browser scroll there: the box scrolls its own text to the new chip.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../host', async (original) => ({
  ...(await original<typeof import('../../host')>()),
  host: { available: true, engine: false, demo: false, send: () => {}, on: () => () => {} },
}))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../../Tip', () => ({ Tip: () => null }))

const { Composer } = await import('../../Composer')

let grown: (() => void)[] = []
/** How far down the chips' line is in the whole text. */
let line = 0
let root: Root
let host: HTMLElement

beforeEach(async () => {
  localStorage.clear()
  grown = []
  // happy-dom has no motion and lays nothing out: a box 240 px high.
  Element.prototype.animate = function () {
    return {
      finished: new Promise<void>((done) => grown.push(done)),
      cancel() {},
    } as unknown as Animation
  }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const field = this.closest('.yl-chat__field')
    const bottom = this.matches('.yl-inline') ? line - (field?.scrollTop ?? 0) : 240
    return { top: bottom - 22, bottom, left: 0, right: 0, width: 0, height: 22 } as DOMRect
  })
  // Nor a place under the pointer: what is dropped goes to the end.
  Object.assign(document, { caretRangeFromPoint: () => null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<Composer />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const field = () => host.querySelector<HTMLElement>('.yl-chat__field')!
const drop = () =>
  act(async () => {
    const e = new Event('drop', { bubbles: true, cancelable: true })
    const files = [new File(['x'], 'notes.txt', { type: 'text/plain' })]
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files } })
    host.querySelector('.yl-chat__card')!.dispatchEvent(e)
  })

it('scrolls to a chip put in below what is seen, and again once it has grown onto a new line', async () => {
  line = 300
  await drop()
  expect(field().querySelector('.yl-inline')).not.toBeNull()
  expect(field().scrollTop).toBe(64)
  line = 322
  await act(async () => grown.forEach((done) => done()))
  expect(field().scrollTop).toBe(86)
})

it('leaves the text where it is when the chip is in sight', async () => {
  line = 60
  await drop()
  expect(field().querySelector('.yl-inline')).not.toBeNull()
  expect(field().scrollTop).toBe(0)
})

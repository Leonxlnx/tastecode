// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FindBar } from './FindBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The view shows 600 px of a column in which the words stand `at` from its top. */
const VIEW = 600
let at = 0
let root: Root
let page: HTMLElement
let scroller: HTMLElement
let went: ScrollToOptions[]

beforeEach(async () => {
  went = []
  page = document.createElement('div')
  page.innerHTML = `<div id="scroll"><div id="column"><p>The needle is here</p></div></div>
    <div id="bar"></div>`
  document.body.append(page)
  scroller = page.querySelector<HTMLElement>('#scroll')!
  scroller.scrollTo = ((to: ScrollToOptions) => {
    went.push(to)
    // A glide gets there by and by.
    if (to.behavior !== 'smooth') scroller.scrollTop = to.top!
  }) as typeof scroller.scrollTo
  const rect = (top: number, height: number) =>
    ({ top, bottom: top + height, height, left: 0, right: 700, width: 700 }) as DOMRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(0, VIEW))
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(() =>
    rect(at - scroller.scrollTop, 20),
  )
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }))
  root = createRoot(page.querySelector('#bar')!)
  await act(async () =>
    root.render(
      <FindBar
        column={{ current: page.querySelector<HTMLElement>('#column') }}
        scroller={{ current: scroller }}
        whole
        live={false}
        comes={() => false}
        boxOf={() => null}
        onSearch={() => {}}
        onReveal={() => {}}
        onClose={() => {}}
      />,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const type = (text: string) =>
  act(async () => {
    const field = page.querySelector<HTMLInputElement>('.yl-find__field')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
const happens = (event: Event) => act(async () => void scroller.dispatchEvent(event))
const inView = () => at - scroller.scrollTop >= 0 && at - scroller.scrollTop < VIEW

describe('Find in chat', () => {
  it('is where the match is once its glide has ended, though that moved meanwhile', async () => {
    at = 2000
    await type('needle')
    expect(went).toEqual([{ top: 1800, behavior: 'smooth' }])
    // Earlier turns come in above it while the view is on its way.
    at = 9000
    scroller.scrollTop = 1800
    await happens(new Event('scrollend'))
    expect(went.at(-1)).toEqual({ top: 8800, behavior: 'auto' })
    expect(inView()).toBe(true)
    // Looked at once: what scrolls later is the reader.
    scroller.scrollTop = 0
    await happens(new Event('scrollend'))
    expect(went).toHaveLength(2)
  })

  it('leaves the view to the reader who takes it during the glide', async () => {
    at = 2000
    await type('needle')
    scroller.scrollTop = 300
    await happens(new Event('wheel'))
    await happens(new Event('scrollend'))
    expect(went).toHaveLength(1)
  })
})

// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunOut } from './RunOut'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLElement
let root: Root
/** The text's height: 18 px a line, in a box of 300. */
const height = (el: Element) => Math.max(300, el.textContent!.split('\n').length * 18)
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return height(this)
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const lines = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, n) => `line ${from + n}`).join('\n')
const show = (output: string, cut = false) =>
  act(() => root.render(<RunOut output={output} cut={cut} />))
const box = () => host.querySelector<HTMLElement>('.yl-tl__out')!
const scrollTo = (top: number) =>
  act(() => {
    box().scrollTop = top
    box().dispatchEvent(new Event('scroll'))
  })

describe('what a command printed', () => {
  it('opens at its end and follows it', () => {
    show(lines(0, 100))
    expect(box().scrollTop).toBe(100 * 18)
    show(lines(0, 140))
    expect(box().scrollTop).toBe(140 * 18)
  })

  it('says over it that earlier output is hidden, only when it is', () => {
    show(lines(0, 100))
    expect(host.querySelector('.yl-tl__cut')).toBeNull()
    show(lines(50, 150), true)
    expect(box().textContent!.startsWith('Earlier output is hidden\nline 50\n')).toBe(true)
  })

  it('stands still while you read further up, and goes on once you are back at its end', () => {
    show(lines(0, 100), true)
    scrollTo(200)
    show(lines(60, 160), true)
    expect(box().textContent).toContain('line 0\n')
    expect(box().textContent).not.toContain('line 159')
    expect(box().scrollTop).toBe(200)
    scrollTo(101 * 18 - 300)
    expect(box().textContent).toContain('line 159')
    expect(box().scrollTop).toBe(101 * 18)
  })
})

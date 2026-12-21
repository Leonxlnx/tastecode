// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { KeepPlace } from './KeepPlace'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** A scroller whose height the test sets, counting how often it is read (each read lays out). */
function scroller() {
  const box = { height: 1000, reads: 0, scrollTop: 600 }
  const el = {
    get scrollHeight() {
      box.reads++
      return box.height
    },
    get scrollTop() {
      return box.scrollTop
    },
    set scrollTop(value: number) {
      box.scrollTop = value
    },
  } as unknown as HTMLDivElement
  return { box, ref: { current: el } }
}

describe('keeping your place when earlier turns go in', () => {
  it('reads nothing while only the chat renders again (a streamed piece, more turns drawn)', () => {
    const { box, ref } = scroller()
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<KeepPlace chat="c" first="a" box={ref} />))
    for (let i = 0; i < 20; i++) {
      box.height += 40
      act(() => root.render(<KeepPlace chat="c" first="a" box={{ ...ref }} />))
    }
    expect(box.reads).toBe(0)
    expect(box.scrollTop).toBe(600)
  })

  it('moves down by what went in above, measured just before it went in', () => {
    const { box, ref } = scroller()
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<KeepPlace chat="c" first="b" box={ref} />))
    // React reads the height before the new first item is in the page; the test puts it in after.
    let before = 0
    const el = ref.current as unknown as { scrollHeight: number }
    const real = Object.getOwnPropertyDescriptor(el, 'scrollHeight')!.get!
    Object.defineProperty(el, 'scrollHeight', {
      get() {
        const value = real.call(el) as number
        if (!before) {
          before = value
          box.height += 750
        }
        return value
      },
    })
    act(() => root.render(<KeepPlace chat="c" first="a" box={ref} />))
    expect(before).toBe(1000)
    expect(box.scrollTop).toBe(600 + 750)
  })

  it('leaves a newly opened chat alone', () => {
    const { box, ref } = scroller()
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<KeepPlace chat="c" first="a" box={ref} />))
    box.height = 5000
    act(() => root.render(<KeepPlace chat="d" first="x" box={ref} />))
    expect(box.reads).toBe(0)
    expect(box.scrollTop).toBe(600)
  })
})

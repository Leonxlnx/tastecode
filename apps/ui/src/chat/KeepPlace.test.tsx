// @vitest-environment happy-dom
import { act, useInsertionEffect } from 'react'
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

describe('keeping your place when a turn ends', () => {
  /** A column of messages 100 px tall each, in a view 300 px tall. */
  function column(items: string[], scrollTop: number) {
    const box = document.createElement('div')
    const place = (el: Element, top: number, height: number) =>
      (el.getBoundingClientRect = () => ({ top, bottom: top + height, height }) as DOMRect)
    const fill = (rows: string[]) => {
      box.replaceChildren(
        ...rows.map((id, at) => {
          const row = document.createElement('p')
          if (id) row.dataset['item'] = id
          row.getBoundingClientRect = () => {
            const top = at * 100 - box.scrollTop
            return { top, bottom: top + 100, height: 100 } as DOMRect
          }
          return row
        }),
      )
      Object.defineProperty(box, 'scrollHeight', { configurable: true, value: rows.length * 100 })
    }
    Object.defineProperty(box, 'clientHeight', { value: 300 })
    place(box, 0, 300)
    fill(items)
    box.scrollTop = scrollTop
    return { box, fill }
  }
  /** Ends the turn, its steps coming back as rows of their own (the rows without a name). */
  function end(scrollTop: number) {
    const { box, fill } = column(['u1', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'], scrollTop)
    const root = createRoot(document.createElement('div'))
    // Drawn after the column's own rows, as in the chat.
    function Rows({ rows }: { rows: string[] }) {
      useInsertionEffect(() => fill(rows), [rows])
      return null
    }
    const draw = (rows: string[], ended: string) =>
      act(() =>
        root.render(
          <>
            <KeepPlace chat="c" first="u1" ended={ended} box={{ current: box as HTMLDivElement }} />
            <Rows rows={rows} />
          </>,
        ),
      )
    draw(['u1', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'], 't0')
    draw(['u1', '', '', '', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'], 't1')
    return box.scrollTop
  }

  it('puts the message you read back where it was', () => {
    expect(end(230)).toBe(230 + 300)
  })

  it('leaves a view at the end to what follows the end', () => {
    expect(end(500)).toBe(500)
  })
})

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { glideColumns } from './columns'

let resized: (() => void) | undefined
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(then: () => void) {
        resized = then
      }
      observe() {}
      disconnect() {
        resized = undefined
      }
    },
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

/** A table of two columns; the second stands at `place.second`, in a chat `place.room` wide. */
function table() {
  document.body.innerHTML =
    '<div id="sheet"><div id="box"><table><thead><tr><th>a</th><th>b</th></tr></thead>' +
    '<tbody><tr><td>1</td><td>2</td></tr></tbody></table></div></div>'
  const place = { second: 80, room: 600 }
  const box = document.getElementById('box')!
  Object.defineProperty(box.parentElement, 'clientWidth', {
    configurable: true,
    get: () => place.room,
  })
  const [first, second] = box.querySelectorAll('th')
  Object.defineProperty(first, 'offsetLeft', { configurable: true, get: () => 0 })
  Object.defineProperty(second, 'offsetLeft', { configurable: true, get: () => place.second })
  const moved: string[] = []
  HTMLElement.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    moved.push(`${this.textContent} ${String(frames[0]!['translate'])}`)
    return {} as Animation
  } as typeof HTMLElement.prototype.animate
  const row = () => {
    const made = box.querySelector('tbody > tr')!.cloneNode(true) as HTMLElement
    made.children[0]!.textContent = '3'
    made.children[1]!.textContent = '4'
    box.querySelector('tbody')!.append(made)
  }
  return { box, place, moved, row }
}

describe('glideColumns', () => {
  it('has nothing laid out while the table is drawn', () => {
    const { box } = table()
    let reads = 0
    for (const cell of box.querySelectorAll('th'))
      Object.defineProperty(cell, 'offsetLeft', { get: () => reads++ })
    Object.defineProperty(box.parentElement, 'clientWidth', { get: () => reads++ })
    glideColumns(box)
    expect(reads).toBe(0)
  })

  it('glides the columns after one that a new row made wider', () => {
    const { box, place, moved, row } = table()
    const stop = glideColumns(box)
    resized!()
    row()
    place.second = 120
    resized!()
    expect(moved).toEqual(['b -40px 0', '2 -40px 0', '4 -40px 0'])
    stop()
    expect(resized).toBeUndefined()
  })

  it('takes the new place at once in a table of many rows', () => {
    const { box, place, moved, row } = table()
    glideColumns(box)
    resized!()
    for (let i = 0; i < 40; i++) row()
    place.second = 120
    resized!()
    expect(moved).toEqual([])
  })

  it('moves nothing when the chat itself got wider', () => {
    const { box, place, moved, row } = table()
    glideColumns(box)
    resized!()
    place.second = 120
    place.room = 700
    resized!()
    // The next row that changes nothing moves nothing either.
    row()
    resized!()
    expect(moved).toEqual([])
  })
})

// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The designer's demo chats (a plain browser, no host): example projects to order.
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: true, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const { ChatList } = await import('./ChatList')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROW = 30
/** One that says its project: 44 px and the gap after it. */
const TALL = 46
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

// happy-dom lays nothing out: the shown rows stand one under the other in a 240 px wide
// list, those of two lines taller; rows folded away (Show more) take no room.
const realRect = HTMLElement.prototype.getBoundingClientRect
const realRects = HTMLElement.prototype.getClientRects
function folded(el: Element) {
  return !!el.closest('.yl-acc:not([data-open])')
}
function shownRows() {
  return [...document.querySelectorAll<HTMLElement>('.yl-crow')].filter((one) => !folded(one))
}
beforeEach(() => {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains('yl-chats')) return new DOMRect(0, 0, 240, 4000)
    if (this.classList.contains('yl-chats__pins')) {
      const rows = [...this.querySelectorAll<HTMLElement>('.yl-crow')]
      const tops = rows.map((one) => one.getBoundingClientRect().top)
      return new DOMRect(0, Math.min(...tops), 240, rows.length * TALL)
    }
    const row = this.classList.contains('yl-crow') ? this : null
    if (row) {
      const rows = shownRows()
      const at = rows.indexOf(row)
      const room = (one: HTMLElement) => (one.dataset['tall'] === undefined ? ROW : TALL)
      const top = rows.slice(0, Math.max(0, at)).reduce((sum, one) => sum + room(one), 0)
      return new DOMRect(
        0,
        top,
        240,
        at < 0 ? 0 : row.dataset['tall'] === undefined ? ROW : TALL - 2,
      )
    }
    return realRect.call(this)
  }
  HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
    if (this.classList.contains('yl-crow') && folded(this)) return [] as unknown as DOMRectList
    return [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList
  }
  localStorage.clear()
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})

let root: Root
let host: HTMLElement

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  HTMLElement.prototype.getBoundingClientRect = realRect
  HTMLElement.prototype.getClientRects = realRects
})

const onSelect = vi.fn()

async function show() {
  onSelect.mockClear()
  await act(async () =>
    root.render(
      <ChatList selected={null} onSelect={onSelect} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
}

function main(title: string) {
  const row = [...host.querySelectorAll<HTMLElement>('.yl-crow')].find(
    (one) => one.querySelector('.yl-crow__text')?.textContent === title,
  )
  return row!.querySelector<HTMLButtonElement>('.yl-crow__main')!
}

function centerOf(title: string) {
  const row = main(title).closest<HTMLElement>('.yl-crow')!
  const box = row.getBoundingClientRect()
  return { x: 100, y: box.top + box.height / 2 }
}

const pointer = (type: string, x: number, y: number) =>
  new PointerEvent(type, { clientX: x, clientY: y, button: 0, buttons: 1, bubbles: true })

async function drag(title: string, path: { x: number; y: number }[], end: 'up' | 'escape' = 'up') {
  const from = centerOf(title)
  await act(async () => {
    main(title).dispatchEvent(pointer('pointerdown', from.x, from.y))
  })
  for (const at of path) {
    await act(async () => {
      window.dispatchEvent(pointer('pointermove', at.x, at.y))
    })
  }
  await act(async () => {
    if (end === 'escape')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    else window.dispatchEvent(pointer('pointerup', path.at(-1)!.x, path.at(-1)!.y))
    // A browser sends the click that follows a release at once, before any timer.
    main(title).click()
  })
}

describe('Pinned', () => {
  const pinnedTitles = () =>
    [...host.querySelectorAll('.yl-chats__pins .yl-crow__text')].map((one) => one.textContent)

  it('keeps a pinned chat pinned when it is let go outside the list', async () => {
    await show()
    const before = pinnedTitles()
    expect(before.length).toBeGreaterThan(0)
    await drag(before[0]!, [
      { x: 100, y: 600 },
      { x: 900, y: 600 },
    ])
    expect(pinnedTitles()).toEqual(before)
  })

  it('unpins a pinned chat let go on the list below Pinned', async () => {
    await show()
    const before = pinnedTitles()
    await drag(before[0]!, [
      { x: 100, y: 600 },
      { x: 120, y: 900 },
    ])
    expect(pinnedTitles()).toEqual(before.slice(1))
  })

  it('moves a pinned chat by where its row is, wherever in it it was pressed', async () => {
    await show()
    while (pinnedTitles().length < 3)
      await act(async () =>
        host.querySelector<HTMLElement>('.yl-crow:not([data-tall]) [aria-label="Pin"]')!.click(),
      )
    const [one, two, three] = pinnedTitles()
    const top = main(one!).closest('.yl-crow')!.getBoundingClientRect().top
    // `at`: how far down in the first row it is pressed; `by`: how far it is taken from there.
    const move = async (at: number, by: { x: number; y: number }) => {
      const pressed = main(pinnedTitles()[0]!).closest('.yl-crow')!
      const on = pressed.querySelector(at > 22 ? '.f-where' : '.yl-crow__main')!
      const to = { x: 60 + by.x, y: top + at + by.y }
      await act(async () => on.dispatchEvent(pointer('pointerdown', 60, top + at)))
      await act(async () => window.dispatchEvent(pointer('pointermove', to.x, to.y)))
      await act(async () => window.dispatchEvent(pointer('pointerup', to.x, to.y)))
      await act(async () => new Promise((done) => setTimeout(done)))
    }
    // A press that slips is none to move it.
    for (const at of [4, 20, 24, 33, 43]) {
      await move(at, { x: 5, y: 0 })
      await move(at, { x: 3, y: 4 })
      expect(pinnedTitles()).toEqual([one, two, three])
    }
    await move(30, { x: 0, y: 50 })
    expect(pinnedTitles()).toEqual([two, one, three])
    await move(5, { x: 0, y: 50 })
    expect(pinnedTitles()).toEqual([one, two, three])
    await move(30, { x: 0, y: 80 })
    expect(pinnedTitles()).toEqual([two, three, one])
  })
})

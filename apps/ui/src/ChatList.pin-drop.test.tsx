// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PIN_STEP, RAIL_WIDTH, ROW_STEP } from './features/sidebar/layout'

// The designer's demo chats (a plain browser, no host): example projects to order.
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: true, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const { ChatList } = await import('./ChatList')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

// happy-dom lays nothing out. Pins have a project line, and folded rows take no room.
const step = (row: HTMLElement) => (row.hasAttribute('data-pin') ? PIN_STEP : ROW_STEP)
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
    if (this.classList.contains('yl-chats')) return new DOMRect(0, 0, RAIL_WIDTH, 4000)
    if (this.classList.contains('yl-chats__pins')) {
      return new DOMRect(0, 0, RAIL_WIDTH, this.children.length * PIN_STEP)
    }
    const row = this.classList.contains('yl-crow') ? this : null
    if (row) {
      const rows = shownRows()
      const at = rows.indexOf(row)
      const top = rows.slice(0, at).reduce((sum, one) => sum + step(one), 0)
      return new DOMRect(0, top, RAIL_WIDTH, at < 0 ? 0 : step(row))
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

  it('inserts a chat between two taller pins near the new right edge', async () => {
    await show()
    const [first, second] = pinnedTitles()
    const title = 'Offline transcript cache'
    await drag(title, [{ x: RAIL_WIDTH - 5, y: PIN_STEP + 10 }])
    expect(pinnedTitles()).toEqual([first, title, second])
    expect(onSelect).not.toHaveBeenCalled()
  })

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
})

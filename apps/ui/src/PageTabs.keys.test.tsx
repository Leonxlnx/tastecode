// @vitest-environment happy-dom
import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./running', () => ({ drawRunning: () => {} }))

const { PageTabs, moveTab } = await import('./PageTabs')
type Pages = import('./PageTabs').Pages
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
  oncancel: null,
})

// The tabs' tips are popovers, which happy-dom lacks.
proto['showPopover'] ??= () => {}
proto['hidePopover'] ??= () => {}

// happy-dom lays nothing out: each tab is 100 px wide, in its order, from the left.
const WIDTH = 100
const left = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft')
const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('yl-ptab') ? Number(this.style.order || 0) * WIDTH : 0
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('yl-ptab') ? WIDTH : 0
    },
  })
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

let root: Root
let host: HTMLElement
let moves: [string, number][] = []

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  if (left) Object.defineProperty(HTMLElement.prototype, 'offsetLeft', left)
  if (width) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', width)
  moves = []
  closed = []
})

const START: Pages = {
  tabs: [
    { id: 'a', page: 'new-chat' },
    { id: 'b', page: 'settings' },
    { id: 'c', page: 'pull-requests' },
  ],
  on: 'a',
}

let closed: string[] = []

function Strip({ start = START }: { start?: Pages }) {
  const [pages, setPages] = useState(start)
  const corner = useRef<HTMLElement>(null)
  return (
    <PageTabs
      pages={pages}
      corner={corner}
      hidden={false}
      onPick={(id) => setPages((was) => ({ ...was, on: id }))}
      onClose={(id) => closed.push(id)}
      onNew={() => {}}
      onMove={(id, to) => {
        moves.push([id, to])
        setPages((was) => moveTab(was, id, to))
      }}
    />
  )
}

const order = () =>
  [...host.querySelectorAll<HTMLElement>('.yl-ptab:not([data-leaving])')]
    .sort((x, y) => Number(x.style.order) - Number(y.style.order))
    .map((one) => one.dataset['tab'])

const key = (target: Element, init: KeyboardEventInit) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })

describe('moving a top tab from the keyboard', () => {
  it('moves the tab that is up one place with Ctrl+Shift+PageDown and PageUp', async () => {
    await act(async () => root.render(<Strip />))
    const tab = document.getElementById('yl-mtab-a')!
    await key(tab, { key: 'PageDown', ctrlKey: true, shiftKey: true })
    expect(order()).toEqual(['b', 'a', 'c'])
    await key(tab, { key: 'PageDown', ctrlKey: true, shiftKey: true })
    expect(order()).toEqual(['b', 'c', 'a'])
    // Not past the end.
    await key(tab, { key: 'PageDown', ctrlKey: true, shiftKey: true })
    expect(order()).toEqual(['b', 'c', 'a'])
    await key(tab, { key: 'PageUp', ctrlKey: true, shiftKey: true })
    expect(order()).toEqual(['b', 'a', 'c'])
    // The tab that is up stays up.
    expect(tab.getAttribute('aria-selected')).toBe('true')
  })

  it('leaves plain PageUp and PageDown alone', async () => {
    await act(async () => root.render(<Strip />))
    await key(document.getElementById('yl-mtab-a')!, { key: 'PageDown' })
    expect(order()).toEqual(['a', 'b', 'c'])
  })
})

describe('closing a top tab', () => {
  const middleClick = (tab: string) =>
    act(async () => {
      host
        .querySelector(`.yl-ptab[data-tab="${tab}"]`)!
        .dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }))
    })

  it('takes its button, a middle click or Delete while there are others', async () => {
    await act(async () => root.render(<Strip />))
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.yl-ptab[data-tab="b"] .yl-ptab__close')!.click(),
    )
    await middleClick('c')
    await key(document.getElementById('yl-mtab-a')!, { key: 'Delete' })
    expect(closed).toEqual(['b', 'c', 'a'])
  })

  it('is not there for the last one', async () => {
    await act(async () =>
      root.render(<Strip start={{ tabs: [{ id: 'b', page: 'settings' }], on: 'b' }} />),
    )
    expect(host.querySelector('.yl-ptab__close')).toBeNull()
    await middleClick('b')
    await key(document.getElementById('yl-mtab-b')!, { key: 'Delete' })
    expect(closed).toEqual([])
  })
})

describe('dragging a top tab', () => {
  const pointer = (type: string, x: number) =>
    new PointerEvent(type, {
      clientX: x,
      clientY: 10,
      button: 0,
      buttons: 1,
      bubbles: true,
      pointerId: 1,
    })

  it('puts the tab back where it was picked up on Escape', async () => {
    await act(async () => root.render(<Strip />))
    const tab = host.querySelector<HTMLElement>('.yl-ptab[data-tab="a"]')!
    await act(async () => {
      tab.dispatchEvent(pointer('pointerdown', 50))
    })
    await act(async () => {
      window.dispatchEvent(pointer('pointermove', 60))
    })
    await act(async () => {
      window.dispatchEvent(pointer('pointermove', 260))
    })
    expect(order()).not.toEqual(['a', 'b', 'c'])
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(order()).toEqual(['a', 'b', 'c'])
    // The release after Escape moves nothing.
    const before = moves.length
    await act(async () => {
      window.dispatchEvent(pointer('pointerup', 260))
    })
    expect(moves.length).toBe(before)
  })
})

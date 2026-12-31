// @vitest-environment happy-dom
import type { Place } from '@yolren/contracts'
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
const { projectsOf } = await import('./chats')
const { PROJECT_ORDER_KEY, CLASSIC_PROJECT_ORDER_KEY } = await import('./features/sidebar/order')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROW = 30
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

const NAMES = ['yolren', 'tastecode', 'mobile', 'infra']

// happy-dom lays nothing out. Every project is folded (one 30 px header), one under the
// other, in a 240 px wide list.
const realRect = HTMLElement.prototype.getBoundingClientRect
function groups() {
  return [...document.querySelectorAll<HTMLElement>('.yl-chats__group--project')]
}
let root: Root
let host: HTMLElement
beforeEach(() => {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains('yl-chats')) return new DOMRect(0, 0, 240, 4000)
    const group = this.closest<HTMLElement>('.yl-chats__group--project')
    if (group && (this === group || this.classList.contains('yl-cproj__row'))) {
      return new DOMRect(0, 100 + groups().indexOf(group) * ROW, 240, ROW)
    }
    return realRect.call(this)
  }
  localStorage.clear()
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({
      organize: 'project',
      sort: 'updated',
      collapsed: NAMES.map((name) => `project:${name}`),
      more: [],
    }),
  )
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  HTMLElement.prototype.getBoundingClientRect = realRect
})

async function show() {
  await act(async () =>
    root.render(
      <ChatList selected={null} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
}

const shown = () => groups().map((one) => one.querySelector('.yl-cproj__name')?.textContent)
const head = (name: string) =>
  groups()
    .find((one) => one.querySelector('.yl-cproj__name')?.textContent === name)!
    .querySelector<HTMLButtonElement>('.yl-cproj')!
const centerOf = (name: string) => {
  const box = head(name).closest<HTMLElement>('.yl-chats__group--project')!.getBoundingClientRect()
  return { x: 100, y: box.top + box.height / 2 }
}
const pointer = (type: string, x: number, y: number) =>
  new PointerEvent(type, { clientX: x, clientY: y, button: 0, buttons: 1, bubbles: true })

async function drag(name: string, to: { x: number; y: number }, end: 'up' | 'escape' = 'up') {
  const from = centerOf(name)
  await act(async () => {
    head(name).dispatchEvent(pointer('pointerdown', from.x, from.y))
  })
  await act(async () => {
    window.dispatchEvent(pointer('pointermove', from.x, from.y + (to.y > from.y ? 8 : -8)))
  })
  await act(async () => {
    window.dispatchEvent(pointer('pointermove', to.x, to.y))
  })
  await act(async () => {
    if (end === 'escape')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    else window.dispatchEvent(pointer('pointerup', to.x, to.y))
    // A browser sends the click that follows a release at once.
    head(name).click()
  })
}

describe('ordering projects', () => {
  it('keeps a folded project’s place while all of its chats are pinned', async () => {
    const pinned = ['push-done', 'qr-pairing', 'offline-cache']
    localStorage.setItem('yolren.chats', JSON.stringify({ pinned }))
    await show()
    expect(shown()).toEqual(['yolren', 'tastecode', 'infra'])
    expect([...host.querySelectorAll('.yl-crow__project')].map((one) => one.textContent)).toEqual([
      'mobile',
      'mobile',
      'mobile',
    ])
    await act(async () => {
      head('tastecode').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
      )
    })
    expect(shown()).toEqual(['yolren', 'infra', 'tastecode'])
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Unpin"]')!.click())
    expect(shown()).toEqual(['yolren', 'infra', 'mobile', 'tastecode'])
    expect(head('mobile').getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(head('mobile'))
  })

  it('moves a project with Alt+Down and Alt+Up, and keeps the order on restart', async () => {
    await show()
    expect(shown()).toEqual(NAMES)
    await act(async () => {
      head('yolren').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
      )
    })
    expect(shown()).toEqual(['tastecode', 'yolren', 'mobile', 'infra'])
    expect(document.activeElement).toBe(head('yolren'))
    await act(async () => {
      head('infra').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
      )
    })
    expect(shown()).toEqual(['tastecode', 'yolren', 'infra', 'mobile'])
    expect(JSON.parse(localStorage.getItem(PROJECT_ORDER_KEY)!)).toEqual([
      'tastecode',
      'yolren',
      'infra',
      'mobile',
    ])
    await act(async () => root.unmount())
    root = createRoot(host)
    await show()
    expect(shown()).toEqual(['tastecode', 'yolren', 'infra', 'mobile'])
  })

  it('shows the order 0.5.1 saved', async () => {
    localStorage.setItem(CLASSIC_PROJECT_ORDER_KEY, JSON.stringify(['infra', 'mobile', 'yolren']))
    await show()
    // tastecode is not in it: it goes first, as in 0.5.1.
    expect(shown()).toEqual(['tastecode', 'infra', 'mobile', 'yolren'])
  })

  it('drops a dragged project where it was let go, and does not fold or unfold it', async () => {
    await show()
    const folded = head('yolren').getAttribute('aria-expanded')
    await drag('yolren', { x: 100, y: centerOf('mobile').y + 2 })
    expect(shown()).toEqual(['tastecode', 'mobile', 'yolren', 'infra'])
    expect(head('yolren').getAttribute('aria-expanded')).toBe(folded)
  })

  it('makes room while held, and Escape puts everything back', async () => {
    await show()
    const from = centerOf('yolren')
    await act(async () => {
      head('yolren').dispatchEvent(pointer('pointerdown', from.x, from.y))
    })
    await act(async () => {
      window.dispatchEvent(pointer('pointermove', 100, centerOf('mobile').y + 2))
    })
    const tastecode = head('tastecode').closest<HTMLElement>('.yl-chats__group--project')!
    expect(tastecode.style.translate).toBe(`0 ${-ROW}px`)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(tastecode.style.translate).toBe('')
    expect(shown()).toEqual(NAMES)
    expect(localStorage.getItem(PROJECT_ORDER_KEY)).toBeNull()
  })

  it('changes nothing for a drop outside the list', async () => {
    await show()
    await drag('yolren', { x: 900, y: centerOf('mobile').y })
    expect(shown()).toEqual(NAMES)
    expect(localStorage.getItem(PROJECT_ORDER_KEY)).toBeNull()
  })

  it('keeps a click a click: a press that barely moves folds or unfolds it', async () => {
    await show()
    const before = head('yolren').getAttribute('aria-expanded')
    const from = centerOf('yolren')
    await act(async () => {
      head('yolren').dispatchEvent(pointer('pointerdown', from.x, from.y))
      window.dispatchEvent(pointer('pointermove', from.x + 2, from.y + 2))
      window.dispatchEvent(pointer('pointerup', from.x + 2, from.y + 2))
      head('yolren').click()
    })
    expect(head('yolren').getAttribute('aria-expanded')).not.toBe(before)
    expect(shown()).toEqual(NAMES)
  })
})

describe('projectsOf with an order', () => {
  const place = (path: string, pinned = false): Place =>
    ({ path, name: path.slice(3), pinned }) as Place

  it('keeps pinned projects above the rest, each group in your order', () => {
    const places = [
      place('D:\\alpha', true),
      place('D:\\beta'),
      place('D:\\gamma', true),
      place('D:\\delta'),
    ]
    const order = ['D:\\delta', 'D:\\gamma', 'D:\\beta', 'D:\\alpha']
    expect(projectsOf([], false, places).map((one) => one.name)).toEqual([
      'alpha',
      'gamma',
      'beta',
      'delta',
    ])
    expect(projectsOf([], false, places, order).map((one) => one.name)).toEqual([
      'gamma',
      'alpha',
      'delta',
      'beta',
    ])
  })
})

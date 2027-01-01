// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// All chats with 2,000 chats made every row (2,001 rows, about 2 s to appear, a 7.9 s freeze
// on the way back to Projects). Only the rows near the visible part are made now.
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const MANY = 2000
const NOW = Date.UTC(2026, 11, 18, 6, 0)
const BIG: ChatSummary[] = Array.from(
  { length: MANY },
  (_, i) =>
    ({
      id: `c${String(i).padStart(4, '0')}`,
      title: `Chat ${i}`,
      cwd: `D:\\p${i % 20}`,
      created: NOW - i * 60_000,
      updated: NOW - i * 60_000,
      state: 'idle',
    }) as unknown as ChatSummary,
)

const readAhead = vi.hoisted(() => vi.fn())
vi.mock('./chat/store', async (original) => {
  const real = await original<typeof import('./chat/store')>()
  return { ...real, useChats: () => BIG, useChatsKnown: () => true, readAhead }
})

const { ChatList } = await import('./ChatList')
const { WINDOW_OVER } = await import('./WindowedRows')
const { REST_MS } = await import('./features/sidebar/rest')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Two lines, the name and its project. */
const ROW = 46
const VIEW = 13 * ROW
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['showPopover'] ??= () => {}
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

// happy-dom lays nothing out: the list scrolls by `scrolled` px under a 598 px high sidebar;
// the flat list starts at its top.
let scrolled = 0
const realRect = HTMLElement.prototype.getBoundingClientRect
let root: Root
let host: HTMLElement
beforeEach(() => {
  scrolled = 0
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains('yl-chats')) return new DOMRect(0, 0, 240, VIEW)
    // Drop to pin, open at the list's top while a chat is held.
    if (this.classList.contains('yl-chats__dropwrap')) return new DOMRect(0, 0, 240, ROW)
    if (this.parentElement?.classList.contains('yl-chats__group') && !this.dataset['flip'])
      return new DOMRect(0, -scrolled, 240, 0)
    return realRect.call(this)
  }
  localStorage.clear()
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize: 'list', sort: 'updated', collapsed: [], more: [] }),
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

const rows = () => [...host.querySelectorAll<HTMLElement>('.yl-crow')]
const titles = () => rows().map((one) => one.querySelector('.yl-crow__text')?.textContent)
/** The list's height: the rows made and the room kept for the others. */
const height = () =>
  [...host.querySelectorAll<HTMLElement>('.yl-chats__group > *')].reduce(
    (sum, one) =>
      sum + (one.classList.contains('yl-crow') ? ROW : parseFloat(one.style.height || '0')),
    0,
  )

async function scrollTo(px: number) {
  scrolled = px
  await act(async () => {
    host.querySelector('.yl-chats')!.dispatchEvent(new Event('scroll'))
  })
}

describe('All chats with 2,000 chats', () => {
  it('makes only the rows near the visible part, newest first, and keeps the full height', async () => {
    await show()
    const made = rows().length
    expect(made).toBeGreaterThanOrEqual(VIEW / ROW)
    expect(made).toBeLessThanOrEqual(VIEW / ROW + 2 * WINDOW_OVER + 10)
    expect(titles().slice(0, 3)).toEqual(['Chat 0', 'Chat 1', 'Chat 2'])
    expect(height()).toBe(MANY * ROW)
  })

  it('makes the rows that scroll into view, in their places', async () => {
    await show()
    await scrollTo(1000 * ROW)
    const shown = titles()
    expect(shown).toContain('Chat 1000')
    expect(shown).toContain(`Chat ${1000 + VIEW / ROW - 1}`)
    expect(shown).not.toContain('Chat 0')
    expect(rows().length).toBeLessThanOrEqual(VIEW / ROW + 2 * WINDOW_OVER + 20)
    // In order, with the room of the rows before them above.
    const first = Number(shown[0]!.slice('Chat '.length))
    expect(shown).toEqual(Array.from({ length: shown.length }, (_, i) => `Chat ${first + i}`))
    const above = host.querySelector<HTMLElement>('.yl-chats__group > div[aria-hidden][style]')
    expect(parseFloat(above!.style.height)).toBe(first * ROW)
    expect(height()).toBe(MANY * ROW)
  })

  it('reads a chat ahead once the pointer or the focus rests on its row', async () => {
    await show()
    vi.useFakeTimers()
    try {
      const over = (from: Element, to: Element) => {
        const init = { bubbles: true }
        from.dispatchEvent(new PointerEvent('pointerout', { ...init, relatedTarget: to }))
        to.dispatchEvent(new PointerEvent('pointerover', { ...init, relatedTarget: from }))
      }
      const [first, second, third, fourth] = rows()
      // Passed on the way down: nothing is read for those.
      over(host, first!)
      vi.advanceTimersByTime(REST_MS - 10)
      over(first!, second!)
      vi.advanceTimersByTime(REST_MS - 10)
      over(second!, third!)
      expect(readAhead).not.toHaveBeenCalled()
      vi.advanceTimersByTime(REST_MS)
      expect(readAhead.mock.calls).toEqual([['c0002']])
      over(third!, host)
      await act(async () => fourth!.querySelector<HTMLElement>('.yl-crow__main')!.focus())
      vi.advanceTimersByTime(REST_MS)
      expect(readAhead.mock.calls).toEqual([['c0002'], ['c0003']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('pins a row dragged from far down the list', async () => {
    await show()
    await scrollTo(1000 * ROW)
    const main = rows()
      .find((one) => one.querySelector('.yl-crow__text')?.textContent === 'Chat 1005')!
      .querySelector<HTMLButtonElement>('.yl-crow__main')!
    const pointer = (type: string, y: number) =>
      new PointerEvent(type, { clientX: 100, clientY: y, button: 0, buttons: 1, bubbles: true })
    await act(async () => main.dispatchEvent(pointer('pointerdown', 300)))
    await act(async () => window.dispatchEvent(pointer('pointermove', 290)))
    await act(async () => window.dispatchEvent(pointer('pointermove', 15)))
    await act(async () => {
      window.dispatchEvent(pointer('pointerup', 15))
      main.click()
    })
    const pinned = [...host.querySelectorAll('.yl-chats__pins .yl-crow__text')].map(
      (one) => one.textContent,
    )
    expect(pinned).toEqual(['Chat 1005'])
  })

  it('keeps the focused row while the list scrolls away from it', async () => {
    await show()
    const main = rows()[2]!.querySelector<HTMLButtonElement>('.yl-crow__main')!
    await act(async () => main.focus())
    await scrollTo(1500 * ROW)
    expect(titles()).toContain('Chat 2')
    expect(document.activeElement).toBe(main)
    expect(height()).toBe(MANY * ROW)
  })

  it('moves between rows by the arrow keys, Home, End and the page keys, also to a row not made', async () => {
    await show()
    const focused = () =>
      document.activeElement?.closest('.yl-crow')?.querySelector('.yl-crow__text')?.textContent
    const press = async (key: string, extra: KeyboardEventInit = {}) =>
      act(async () => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }),
        )
      })
    await act(async () => rows()[0]!.querySelector<HTMLButtonElement>('.yl-crow__main')!.focus())
    await press('ArrowDown')
    expect(focused()).toBe('Chat 1')
    await press('ArrowUp')
    expect(focused()).toBe('Chat 0')
    await press('ArrowUp')
    expect(focused()).toBe('Chat 0')
    // A page: the sidebar's height in rows, less one.
    await press('PageDown')
    expect(focused()).toBe(`Chat ${VIEW / ROW - 1}`)
    await press('PageUp')
    expect(focused()).toBe('Chat 0')
    expect(titles()).not.toContain(`Chat ${MANY - 1}`)
    await press('End')
    expect(focused()).toBe(`Chat ${MANY - 1}`)
    expect(document.activeElement?.classList.contains('yl-crow__main')).toBe(true)
    await press('Home')
    expect(focused()).toBe('Chat 0')
    // Not with Alt, which moves a pinned chat. Shift takes the rows it passes along.
    await press('ArrowDown', { altKey: true })
    expect(focused()).toBe('Chat 0')
    await press('ArrowDown', { shiftKey: true })
    expect(focused()).toBe('Chat 1')
    expect(host.querySelectorAll('.yl-crow[data-chosen]')).toHaveLength(2)
    await press('Escape')
    expect(host.querySelectorAll('.yl-crow[data-chosen]')).toHaveLength(0)
    expect(height()).toBe(MANY * ROW)
  })
})

describe("A project's Show more with many chats", () => {
  it('makes only the rows near the visible part when it opens', async () => {
    localStorage.setItem(
      'yolren.chats.view',
      JSON.stringify({ organize: 'project', sort: 'updated', collapsed: [], more: [] }),
    )
    await show()
    const group = host.querySelector<HTMLElement>('.yl-chats__group--project')!
    const more = group.querySelector<HTMLButtonElement>('.yl-chats__more')!
    // 100 chats in each of the 20 folders.
    expect(more.textContent).toMatch(/Show \d+ more/)
    const hidden = Number(more.textContent!.replace(/\D/g, ''))
    await act(async () => more.click())
    const made = group.querySelectorAll('.yl-crow').length
    expect(made).toBeLessThanOrEqual(100 - hidden + VIEW / ROW + 2 * WINDOW_OVER + 10)
    expect(made).toBeLessThan(100)
  })
})

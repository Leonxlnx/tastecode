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
const { CHAT_ORDER_KEY, CLASSIC_CHAT_ORDER_KEY } = await import('./features/sidebar/order')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROW = 30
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

// happy-dom lays nothing out: every shown row is 30 px tall, one under the other, in a
// 240 px wide list; rows folded away (Show more) take no room.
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
      return new DOMRect(0, Math.min(...tops), 240, rows.length * ROW)
    }
    const row = this.classList.contains('yl-crow') ? this : null
    if (row) {
      const at = shownRows().indexOf(row)
      return new DOMRect(0, at * ROW, 240, at < 0 ? 0 : ROW)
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

/** The titles of a project's shown chats, top first. */
function titlesIn(project: string) {
  const group = [...host.querySelectorAll('.yl-chats__group--project')].find(
    (one) => one.querySelector('.yl-cproj__name')?.textContent === project,
  )
  return [...(group?.querySelectorAll('.yl-crow') ?? [])]
    .filter((one) => !folded(one))
    .map((one) => one.querySelector('.yl-crow__text')?.textContent)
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

const FIRST_FOUR = [
  'Wire agent sessions to the host',
  'Batch terminal output in the host',
  // Older, but it waits for you.
  'Open folder reads git branches',
  'Permissions menu copy',
]

describe('ordering a project’s chats', () => {
  it('starts with what goes on now, then the newest', async () => {
    await show()
    expect(titlesIn('yolren')).toEqual(FIRST_FOUR)
  })

  it('moves a chat one place with Alt+Down and Alt+Up, and keeps the order', async () => {
    await show()
    await act(async () => {
      main(FIRST_FOUR[0]!).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
      )
    })
    expect(titlesIn('yolren')).toEqual([FIRST_FOUR[1], FIRST_FOUR[0], FIRST_FOUR[2], FIRST_FOUR[3]])
    const saved = JSON.parse(localStorage.getItem(CHAT_ORDER_KEY)!) as Record<string, string[]>
    expect(saved['yolren']!.slice(0, 2)).toEqual(['batch-output', 'agent-sessions'])

    await act(async () => {
      main(FIRST_FOUR[2]!).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
      )
    })
    expect(titlesIn('yolren')).toEqual([FIRST_FOUR[1], FIRST_FOUR[2], FIRST_FOUR[0], FIRST_FOUR[3]])

    // A restart reads it back.
    await act(async () => root.unmount())
    root = createRoot(host)
    await show()
    expect(titlesIn('yolren')).toEqual([FIRST_FOUR[1], FIRST_FOUR[2], FIRST_FOUR[0], FIRST_FOUR[3]])
  })

  it('opens the project’s Show more when Alt+Down takes a chat behind it, and keeps the focus', async () => {
    await show()
    const more = () =>
      [...host.querySelectorAll('.yl-chats__group--project')]
        .find((one) => one.querySelector('.yl-cproj__name')?.textContent === 'yolren')!
        .querySelector('.yl-chats__more')!
    expect(more().getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      main(FIRST_FOUR[3]!).focus()
      main(FIRST_FOUR[3]!).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
      )
    })
    expect(more().getAttribute('aria-expanded')).toBe('true')
    expect(titlesIn('yolren').indexOf(FIRST_FOUR[3])).toBe(4)
    expect(document.activeElement).toBe(main(FIRST_FOUR[3]!))
  })

  it('does not move the top chat further up', async () => {
    await show()
    await act(async () => {
      main(FIRST_FOUR[0]!).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
      )
    })
    expect(titlesIn('yolren')).toEqual(FIRST_FOUR)
    expect(localStorage.getItem(CHAT_ORDER_KEY)).toBeNull()
  })

  it('shows the order 0.5.1 saved', async () => {
    localStorage.setItem(
      CLASSIC_CHAT_ORDER_KEY,
      JSON.stringify({
        yolren: ['permissions-copy', 'open-folder', 'batch-output', 'agent-sessions'],
      }),
    )
    await show()
    expect(titlesIn('yolren')).toEqual([...FIRST_FOUR].reverse())
  })

  it('drops a dragged chat where it was let go', async () => {
    await show()
    const below = centerOf(FIRST_FOUR[2]!)
    await drag(FIRST_FOUR[0]!, [
      { x: 100, y: below.y - 20 },
      { x: 100, y: below.y + 2 },
    ])
    expect(titlesIn('yolren')).toEqual([FIRST_FOUR[1], FIRST_FOUR[2], FIRST_FOUR[0], FIRST_FOUR[3]])
    // The release that ended the drag did not open the chat.
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('opens the rows’ room while held, and closes it on Escape with nothing moved', async () => {
    await show()
    const below = centerOf(FIRST_FOUR[2]!)
    const from = centerOf(FIRST_FOUR[0]!)
    await act(async () => {
      main(FIRST_FOUR[0]!).dispatchEvent(pointer('pointerdown', from.x, from.y))
    })
    await act(async () => {
      window.dispatchEvent(pointer('pointermove', 100, below.y + 2))
    })
    const held = main(FIRST_FOUR[0]!).closest<HTMLElement>('.yl-crow')!
    expect(held.hasAttribute('data-slot')).toBe(true)
    expect(main(FIRST_FOUR[1]!).closest<HTMLElement>('.yl-crow')!.style.translate).toBe(
      `0 ${-ROW}px`,
    )
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(held.hasAttribute('data-slot')).toBe(false)
    expect(main(FIRST_FOUR[1]!).closest<HTMLElement>('.yl-crow')!.style.translate).toBe('')
    await act(async () => {
      window.dispatchEvent(pointer('pointerup', 100, below.y + 2))
    })
    expect(titlesIn('yolren')).toEqual(FIRST_FOUR)
    expect(localStorage.getItem(CHAT_ORDER_KEY)).toBeNull()
  })

  it('takes the chosen chats along: they land together, in the order they had', async () => {
    await show()
    const choose = (title: string) =>
      act(async () => {
        main(title).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
      })
    await choose(FIRST_FOUR[2]!)
    await choose(FIRST_FOUR[0]!)
    const last = centerOf(FIRST_FOUR[3]!)
    await drag(FIRST_FOUR[0]!, [
      { x: 100, y: last.y - 20 },
      { x: 100, y: last.y + 2 },
    ])
    expect(titlesIn('yolren')).toEqual([FIRST_FOUR[1], FIRST_FOUR[3], FIRST_FOUR[0], FIRST_FOUR[2]])
    // A chat that is not chosen goes alone.
    await choose(FIRST_FOUR[1]!)
    const top = centerOf(FIRST_FOUR[1]!)
    await drag(FIRST_FOUR[3]!, [
      { x: 100, y: top.y + 10 },
      { x: 100, y: top.y - 2 },
    ])
    expect(titlesIn('yolren')).toEqual([FIRST_FOUR[3], FIRST_FOUR[1], FIRST_FOUR[0], FIRST_FOUR[2]])
  })

  it('changes nothing for a drop outside the list', async () => {
    await show()
    await drag(FIRST_FOUR[0]!, [
      { x: 100, y: centerOf(FIRST_FOUR[2]!).y },
      { x: 900, y: centerOf(FIRST_FOUR[2]!).y },
    ])
    expect(titlesIn('yolren')).toEqual(FIRST_FOUR)
    expect(localStorage.getItem(CHAT_ORDER_KEY)).toBeNull()
  })

  it('keeps a click a click: a small move opens the chat and moves nothing', async () => {
    await show()
    const from = centerOf(FIRST_FOUR[0]!)
    await act(async () => {
      main(FIRST_FOUR[0]!).dispatchEvent(pointer('pointerdown', from.x, from.y))
    })
    await act(async () => {
      window.dispatchEvent(pointer('pointermove', from.x + 2, from.y + 2))
    })
    await act(async () => {
      window.dispatchEvent(pointer('pointerup', from.x + 2, from.y + 2))
    })
    await act(async () => {
      main(FIRST_FOUR[0]!).click()
    })
    expect(onSelect).toHaveBeenCalledWith('agent-sessions', false)
    expect(titlesIn('yolren')).toEqual(FIRST_FOUR)
  })
})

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

  it('cancels a drag onto Pinned with Escape', async () => {
    await show()
    const before = pinnedTitles()
    const target = centerOf(before[0]!)
    await drag(
      FIRST_FOUR[0]!,
      [
        { x: 100, y: target.y - 10 },
        { x: 100, y: target.y },
      ],
      'escape',
    )
    expect(pinnedTitles()).toEqual(before)
  })
})

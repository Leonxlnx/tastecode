// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { EDGE, keepInside, placeOver, placeSheet, unfoldedHeight } from './menuPlace'

// A chat row's More button in a 711 px window (QA's default 1234 x 776 window), the row menu
// 218 px tall, its confirm 101 px more once "Delete chat…" unfolds.
const VIEW = 711
const MENU = 218
const CONFIRM = 101

describe('placeOver', () => {
  it('stands over a box, in line with it, and is capped where the window ends', () => {
    expect(placeOver({ top: 500, left: 56 }, MENU, 60, VIEW)).toEqual({
      left: 56,
      bottom: VIEW - 500 + 6,
      side: 'above',
    })
    expect(placeOver({ top: 300, left: 56 }, 400, 60, VIEW)).toMatchObject({
      side: 'above',
      cap: 300 - 6 - EDGE - 60,
    })
  })

  it('leaves it to the button where the box has no room over it', () => {
    expect(placeOver({ top: 150, left: 56 }, 400, 60, VIEW)).toBeNull()
  })
})

describe('placeSheet', () => {
  it('opens below the anchor when the sheet fits there', () => {
    expect(placeSheet({ top: 280, bottom: 306 }, 120, MENU, 60, VIEW)).toEqual({
      left: 120,
      top: 312,
      side: 'below',
    })
  })

  it('opens above when there is no room below, even for a capped list', () => {
    expect(placeSheet({ top: 600, bottom: 626 }, 120, MENU, 120, VIEW)).toEqual({
      left: 120,
      bottom: VIEW - 600 + 6,
      side: 'above',
    })
  })

  it('opens above rather than cut below where the whole sheet fits there', () => {
    // A row low in the sidebar: 171 px of the list would show below, with nothing to say
    // that there is more.
    const at = { top: 440, bottom: 466 }
    expect(placeSheet(at, 120, 300, 60, VIEW, true)).toEqual({
      left: 120,
      bottom: VIEW - 440 + 6,
      side: 'above',
    })
    // A list with a search field stays where typing makes it shorter.
    expect(placeSheet(at, 120, 300, 60, VIEW)).toEqual({
      left: 120,
      top: 472,
      side: 'below',
      cap: VIEW - EDGE - 472 - 60,
    })
    // Neither side holds all of it: below, as before.
    expect(placeSheet({ top: 260, bottom: 286 }, 120, 500, 60, VIEW, true).side).toBe('below')
  })

  it('caps the list below when only the list does not fit', () => {
    const place = placeSheet({ top: 400, bottom: 426 }, 0, 400, 60, VIEW)
    expect(place).toEqual({ left: 0, top: 432, side: 'below', cap: VIEW - EDGE - 432 - 60 })
  })
})

describe('keepInside', () => {
  it('keeps the place exactly when the grown sheet still fits', () => {
    const place = placeSheet({ top: 280, bottom: 306 }, 120, MENU, 60, VIEW)
    expect(keepInside(place, MENU + CONFIRM, VIEW)).toBe(place)
  })

  it('moves a sheet below the lowest row up just as far as the window edge needs', () => {
    const place = placeSheet({ top: 452, bottom: 478 }, 120, MENU, 60, VIEW)
    expect(place.top).toBe(484)
    const grown = keepInside(place, MENU + CONFIRM, VIEW)
    expect(grown).toEqual({ ...place, top: VIEW - EDGE - (MENU + CONFIRM) })
    expect(grown.top! + MENU + CONFIRM).toBe(VIEW - EDGE)
  })

  it('goes back to where it opened when the row folds again', () => {
    const place = placeSheet({ top: 452, bottom: 478 }, 120, MENU, 60, VIEW)
    expect(keepInside(place, MENU, VIEW)).toBe(place)
  })

  it('never moves a sheet past the top edge', () => {
    const place = { left: 0, top: 300, side: 'below' as const }
    expect(keepInside(place, 900, VIEW).top).toBe(EDGE)
  })

  it('keeps a sheet above its anchor inside the top edge as it grows upwards', () => {
    const place = { left: 0, bottom: 200, side: 'above' as const }
    expect(keepInside(place, 400, VIEW)).toBe(place)
    expect(keepInside(place, 600, VIEW)).toEqual({ ...place, bottom: VIEW - EDGE - 600 })
  })
})

describe('unfoldedHeight', () => {
  const sized = (el: HTMLElement, offset: number, scroll = offset) => {
    Object.defineProperty(el, 'offsetHeight', { value: offset })
    Object.defineProperty(el, 'scrollHeight', { value: scroll })
    return el
  }
  const fold = (open: boolean, now: number, full: number) => {
    const outer = sized(document.createElement('div'), now)
    outer.className = 'yl-acc'
    if (open) outer.setAttribute('data-open', '')
    outer.append(sized(document.createElement('div'), now, full))
    return outer
  }

  it('counts an opening row with its full content and a closing one with none', () => {
    const sheet = sized(document.createElement('div'), 260)
    sheet.append(fold(true, 0, CONFIRM), fold(false, 40, 40))
    expect(unfoldedHeight(sheet)).toBe(260 + CONFIRM - 40)
  })

  it('is the sheet itself when nothing unfolds', () => {
    expect(unfoldedHeight(sized(document.createElement('div'), MENU))).toBe(MENU)
  })
})

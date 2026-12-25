/* Where a menu sheet (ChoiceMenu) sits against the window. `placeSheet` picks the place as the
   sheet opens; `keepInside` keeps that place while the sheet grows afterwards (a tray row that
   unfolds, such as "Delete chat…" and its confirm), moving it only as far as the window's edge
   needs. */

export const GAP = 6
export const EDGE = 8
/** On the right the panel's own edge is at EDGE: a menu stays clear of it. */
export const EDGE_RIGHT = 16
export const LIST_MIN = 140

export type Place = {
  left: number
  top?: number
  bottom?: number
  side: 'below' | 'above'
  cap?: number
}

/** Below the anchor if the sheet fits there, else below with its list capped, else above (the
    same two ways), else as far down as the window allows. `frame` is the sheet's height without
    its scrolling list. With `whole` (a menu of actions: nothing says that its rows scroll) a
    sheet that fits above goes there before its list is capped. */
export function placeSheet(
  at: { top: number; bottom: number },
  left: number,
  height: number,
  frame: number,
  viewHeight: number,
  whole = false,
): Place {
  const below = Math.round(at.bottom + GAP)
  const roomBelow = viewHeight - EDGE - below
  const roomAbove = at.top - GAP - EDGE
  const bottom = Math.round(viewHeight - at.top + GAP)
  if (height <= roomBelow) return { left, top: below, side: 'below' }
  if (whole && height <= roomAbove) return { left, bottom, side: 'above' }
  if (roomBelow - frame >= LIST_MIN) {
    return { left, top: below, side: 'below', cap: Math.floor(roomBelow - frame) }
  }
  if (height <= roomAbove) return { left, bottom, side: 'above' }
  if (roomAbove - frame >= LIST_MIN) {
    return { left, bottom, side: 'above', cap: Math.floor(roomAbove - frame) }
  }
  const top = Math.max(EDGE, Math.min(below, viewHeight - EDGE - height))
  return { left, top: Math.round(top), side: 'below' }
}

/** Over a box as a whole and in line with its left edge, so what is written in it stays in sight; its
    list is capped where the window ends. None when there is no room for that: then it opens at its
    own button (`placeSheet`). */
export function placeOver(
  box: { top: number; left: number },
  height: number,
  frame: number,
  viewHeight: number,
): Place | null {
  const room = box.top - GAP - EDGE
  const place: Place = {
    left: Math.round(Math.max(EDGE, box.left)),
    bottom: Math.round(viewHeight - box.top + GAP),
    side: 'above',
  }
  if (height <= room) return place
  return room - frame >= LIST_MIN ? { ...place, cap: Math.floor(room - frame) } : null
}

/** The opening place, moved just enough that a sheet now `height` tall stays inside the window
    (EDGE from each side). A sheet that still fits keeps its place exactly. */
export function keepInside(place: Place, height: number, viewHeight: number): Place {
  const last = viewHeight - EDGE
  if (place.top !== undefined) {
    if (place.top + height <= last) return place
    return { ...place, top: Math.round(Math.max(EDGE, last - height)) }
  }
  if (place.bottom === undefined || viewHeight - place.bottom - height >= EDGE) return place
  return { ...place, bottom: Math.round(Math.max(EDGE, viewHeight - EDGE - height)) }
}

/** The sheet's height once every unfolding row (.yl-acc) has finished: the rows that are
    opening count with their full content, the ones closing with none. Read right after the
    row's state changed, while its transition is still at its first frame. */
export function unfoldedHeight(sheet: HTMLElement) {
  let height = sheet.offsetHeight
  for (const fold of sheet.querySelectorAll<HTMLElement>('.yl-acc')) {
    const inner = fold.firstElementChild as HTMLElement | null
    height += (fold.hasAttribute('data-open') ? (inner?.scrollHeight ?? 0) : 0) - fold.offsetHeight
  }
  return height
}

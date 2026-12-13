/* Where a menu sheet (ChoiceMenu) sits against the window as it opens. */

export const GAP = 6
export const EDGE = 8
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
    its scrolling list. */
export function placeSheet(
  at: { top: number; bottom: number },
  left: number,
  height: number,
  frame: number,
  viewHeight: number,
): Place {
  const below = Math.round(at.bottom + GAP)
  const roomBelow = viewHeight - EDGE - below
  const roomAbove = at.top - GAP - EDGE
  const bottom = Math.round(viewHeight - at.top + GAP)
  if (height <= roomBelow) return { left, top: below, side: 'below' }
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

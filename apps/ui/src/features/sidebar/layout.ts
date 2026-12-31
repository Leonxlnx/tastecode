/** The scroll window, pin drop targets and module glides use the same sizes as the rows. */
export const RAIL_WIDTH = 288
export const ROW_HEIGHT = 32
export const PIN_HEIGHT = 48
export const ROW_GAP = 2
export const ROW_STEP = ROW_HEIGHT + ROW_GAP
export const PIN_STEP = PIN_HEIGHT + ROW_GAP

export const sidebarSizes = {
  '--nd-rail-w': `${RAIL_WIDTH}px`,
  '--yl-row-h': `${ROW_HEIGHT}px`,
  '--yl-pin-h': `${PIN_HEIGHT}px`,
  '--yl-row-gap': `${ROW_GAP}px`,
}

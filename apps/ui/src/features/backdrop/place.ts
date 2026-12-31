/**
 * Where the background picture lies in the window. It is drawn once, as large as the screen, and
 * never with the window: a sidebar that opens, a panel that is dragged and a window that is resized
 * only show another part of the same still picture. Nothing is cropped or scaled again on the way.
 */

export interface Size {
  width: number
  height: number
}
export interface Point {
  x: number
  y: number
}

/** The largest the window can be: its screen, or the window itself where that is larger. */
export const stageOf = (window: Size, screen: Size): Size => ({
  width: Math.max(1, Math.ceil(window.width), Math.ceil(screen.width || 0)),
  height: Math.max(1, Math.ceil(window.height), Math.ceil(screen.height || 0)),
})

/** The picture as it is drawn: covering the stage, never cut. */
export function drawnOn(stage: Size, picture: Size): Size {
  const scale = Math.max(
    stage.width / Math.max(1, picture.width),
    stage.height / Math.max(1, picture.height),
  )
  return {
    width: Math.max(stage.width, Math.ceil(picture.width * scale)),
    height: Math.max(stage.height, Math.ceil(picture.height * scale)),
  }
}

const within = (value: number, most: number) => Math.min(Math.max(0, value), Math.max(0, most))

/** How far the picture lies out of the window at its left and top, with `focus` (0-1 across and down
    the picture) as near the window's middle as it can be. */
export const placed = (drawn: Size, window: Size, focus: Point): Point => ({
  x: Math.round(within(drawn.width * focus.x - window.width / 2, drawn.width - window.width)),
  y: Math.round(within(drawn.height * focus.y - window.height / 2, drawn.height - window.height)),
})

/** The same place after the window changed: it moves only where the picture would end inside it. */
export const held = (drawn: Size, window: Size, at: Point): Point => ({
  x: Math.floor(within(at.x, drawn.width - window.width)),
  y: Math.floor(within(at.y, drawn.height - window.height)),
})

/** The part of the picture a window shows, as shares of it. */
export function partOf(drawn: Size, window: Size, at: Point) {
  return {
    left: at.x / drawn.width,
    top: at.y / drawn.height,
    width: Math.min(1, window.width / drawn.width),
    height: Math.min(1, window.height / drawn.height),
  }
}

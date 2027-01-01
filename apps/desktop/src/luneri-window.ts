import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'
import {
  restoreMainWindowState,
  type MainWindowState,
  type RestoredMainWindowState,
} from './window-state.js'
import { DEFAULT_ZOOM_FACTOR } from './zoom-shortcuts.js'

/**
 * Window geometry and title bar of the designer's interface (luneri-dev
 * apps/desktop/src/main/index.ts). No title bar or menu bar anywhere: the page's top row
 * (LUNERI_HEAD_HEIGHT) takes their place. macOS keeps its traffic lights inside that row;
 * Windows and Linux get no native buttons at all, the page draws its own and asks main for
 * each action.
 */
/**
 * The least the page is laid out for (its sidebar and right panel make room by themselves,
 * apps/ui `pages/room.ts`). Under a third of a 1920 px screen and half of a 1366 px one, so
 * Windows offers those places for it.
 */
export const LUNERI_MIN_SIZE = { width: 560, height: 480 }
/** The sidebar's colour in each look under a theme of the person's own; the app's where none is. */
export type LuneriGrounds = { dark?: string; light?: string }

/** What the page or the kept file says, taken only as plain `#rrggbb`. */
export function parseLuneriGrounds(value: unknown): LuneriGrounds | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { dark, light } = value as Record<string, unknown>
  const colour = (one: unknown) =>
    typeof one === 'string' && /^#[0-9a-f]{6}$/i.test(one) ? one.toLowerCase() : undefined
  const [inDark, inLight] = [colour(dark), colour(light)]
  return { ...(inDark ? { dark: inDark } : {}), ...(inLight ? { light: inLight } : {}) }
}

let grounds: LuneriGrounds = {}
/** Answers whether that is new. */
export function setLuneriGrounds(next: LuneriGrounds): boolean {
  const same = next.dark === grounds.dark && next.light === grounds.light
  grounds = next
  return !same
}

/**
 * The sidebar's colour (--yl-ground, the designer's `groundColour`), shown before the first
 * frame paints: light or dark as the window is, in the person's theme when there is one.
 */
export const luneriBackground = (dark: boolean) =>
  (dark ? grounds.dark : grounds.light) ?? (dark ? '#090909' : '#f3f4f6')
export const SIDE_CHAT_SIZE = { width: 400, height: 620 }
export const SIDE_CHAT_MIN_SIZE = { width: 320, height: 400 }
/**
 * The page's top row (`--nd-head-h` in apps/ui desktop.css). The two must change together:
 * the traffic lights (14px tall) sit on the row's middle line.
 */
export const LUNERI_HEAD_HEIGHT = 44
const TRAFFIC_LIGHTS_HEIGHT = 14

/**
 * The traffic lights' top, in window points, for a page zoom. The top row is 44 CSS pixels,
 * so it is 44 × zoom points tall and its middle line moves with the zoom; the lights do not
 * scale, so they move to stay on it.
 */
export function trafficLightsY(zoom: number): number {
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  return Math.max(0, Math.round((LUNERI_HEAD_HEIGHT * factor - TRAFFIC_LIGHTS_HEIGHT) / 2))
}

/**
 * The window opens with the lights where the page's default zoom puts the row; the page
 * reports the zoom it actually applies (LUNERI_CHANNELS.zoom) and main moves them from there.
 */
export function luneriTitleBarOptions(
  platform: NodeJS.Platform,
  buttonsX = 16,
): BrowserWindowConstructorOptions {
  return platform === 'darwin'
    ? {
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: buttonsX, y: trafficLightsY(DEFAULT_ZOOM_FACTOR) },
      }
    : { titleBarStyle: 'hidden' }
}

/**
 * The window Restore goes back to on Windows and Linux, which open maximised: most of the
 * work area, centred in it.
 */
export function restoredBounds(workArea: Rectangle): Rectangle {
  const width = Math.min(
    workArea.width,
    Math.max(LUNERI_MIN_SIZE.width, Math.round(workArea.width * 0.8)),
  )
  const height = Math.min(
    workArea.height,
    Math.max(LUNERI_MIN_SIZE.height, Math.round(workArea.height * 0.85)),
  )
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  }
}

/**
 * Where the main window opens. A first launch follows the designer: macOS fills the work
 * area of the display under the pointer, Windows and Linux open maximised. Once a window
 * state was saved, it wins, as in the classic interface.
 */
export function luneriInitialState(
  platform: NodeJS.Platform,
  saved: MainWindowState | undefined,
  pointerWorkArea: Rectangle,
  savedWorkArea: Rectangle | undefined,
): RestoredMainWindowState {
  if (saved && savedWorkArea) {
    return restoreMainWindowState(saved, savedWorkArea, LUNERI_MIN_SIZE, LUNERI_MIN_SIZE)
  }
  if (platform === 'darwin') {
    return { bounds: { ...pointerWorkArea }, fullScreen: false, maximized: false }
  }
  return { bounds: restoredBounds(pointerWorkArea), fullScreen: false, maximized: true }
}

/** The side chat's window: by the right edge of the window it came from, a little down. */
export function sideChatBounds(from: Rectangle | undefined, workArea: Rectangle): Rectangle {
  const right = Math.min(workArea.x + workArea.width, (from?.x ?? 0) + (from?.width ?? 0))
  return {
    ...SIDE_CHAT_SIZE,
    x: Math.max(workArea.x, right - SIDE_CHAT_SIZE.width - 24),
    y: Math.max(workArea.y, (from?.y ?? workArea.y) + 64),
  }
}

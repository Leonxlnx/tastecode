import type { KeyCombo, Point, Size } from './geometry.js'

export type MouseButton = 'left' | 'right' | 'middle'

/**
 * The screen and input of this computer, in screen pixels of its main display. One driver
 * serves every chat; the broker lets one action run at a time.
 *
 * Every driver refuses input aimed at the app's own windows (click, scroll at a point on one;
 * type or key while one has the keyboard focus), checked where the input is sent, with a
 * ComputerDriverError: all five tools reach the screen only through here.
 *
 * `signal` ends the wait for an answer. An action already handed to the system may still
 * finish; `close()` is what stops one under way (it ends the helper process).
 */
export interface ComputerDriver {
  /** The main display's size in physical pixels. */
  screen(signal: AbortSignal): Promise<Size>
  /** The main display scaled to `picture`, as a base64 PNG. */
  screenshot(picture: Size, signal: AbortSignal): Promise<{ png: string; screen: Size }>
  click(at: Point, button: MouseButton, count: number, signal: AbortSignal): Promise<void>
  type(text: string, signal: AbortSignal): Promise<void>
  key(combo: KeyCombo, signal: AbortSignal): Promise<void>
  /** Wheel notches at a point: positive `dy` scrolls down, positive `dx` right. */
  scroll(at: Point, dx: number, dy: number, signal: AbortSignal): Promise<void>
  /** Ends the helper and anything it was doing; the next call starts a new one. */
  close(): void
}

/** A refusal or failure an agent should read, such as a locked screen. */
export class ComputerDriverError extends Error {}

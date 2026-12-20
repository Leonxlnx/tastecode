/**
 * The arithmetic of computer use, kept apart from any platform so it can be tested anywhere.
 *
 * An agent sees the screen as a picture no larger than PICTURE_MAX (a full-size 4K screenshot
 * is too large for a model to read reliably, and models resize large images on their own,
 * which would break the coordinates). Every coordinate an agent passes is a pixel of that
 * picture, (0, 0) at the top left; the server maps it to the screen.
 */

export type Size = { width: number; height: number }
export type Point = { x: number; y: number }

/** The largest picture an agent gets: 1280 x 800, the size computer-use models read best. */
export const PICTURE_MAX: Size = { width: 1280, height: 800 }

/** The picture of a screen: the screen itself when it fits, else scaled down to fit. */
export function pictureSize(screen: Size, max: Size = PICTURE_MAX): Size {
  const scale = Math.max(1, screen.width / max.width, screen.height / max.height)
  return {
    width: Math.max(1, Math.round(screen.width / scale)),
    height: Math.max(1, Math.round(screen.height / scale)),
  }
}

/**
 * A point of the picture as a point of the screen, or undefined when it lies outside the
 * picture (an agent guessing coordinates past the edge must hear so, not click the corner).
 */
export function toScreen(point: Point, screen: Size, max: Size = PICTURE_MAX): Point | undefined {
  const picture = pictureSize(screen, max)
  if (point.x < 0 || point.y < 0 || point.x >= picture.width || point.y >= picture.height) {
    return undefined
  }
  const x = Math.floor(((point.x + 0.5) * screen.width) / picture.width)
  const y = Math.floor(((point.y + 0.5) * screen.height) / picture.height)
  return { x: Math.min(screen.width - 1, x), y: Math.min(screen.height - 1, y) }
}

/** Modifier keys, which a combination holds while it presses its last key. */
export const MODIFIER_KEYS = ['ctrl', 'shift', 'alt', 'meta'] as const
export type ModifierKey = (typeof MODIFIER_KEYS)[number]

/** Named keys the drivers know, besides letters, digits and printable characters. */
export const NAMED_KEYS = [
  'enter',
  'tab',
  'escape',
  'backspace',
  'delete',
  'insert',
  'space',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'capslock',
  'printscreen',
  'contextmenu',
  ...Array.from({ length: 24 }, (_, index) => `f${index + 1}`),
] as const

const ALIASES = {
  control: 'ctrl',
  ctl: 'ctrl',
  option: 'alt',
  opt: 'alt',
  win: 'meta',
  windows: 'meta',
  super: 'meta',
  cmd: 'meta',
  command: 'meta',
  return: 'enter',
  esc: 'escape',
  del: 'delete',
  ins: 'insert',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  pgup: 'pageup',
  pgdn: 'pagedown',
  page_up: 'pageup',
  page_down: 'pagedown',
  menu: 'contextmenu',
  apps: 'contextmenu',
  prtsc: 'printscreen',
  spacebar: 'space',
  plus: '+',
} satisfies Record<string, string>

const NAMED = new Set<string>([...NAMED_KEYS, ...MODIFIER_KEYS])
/** One printable ASCII character a keyboard has a key for, such as "a", "5" or "/". */
const PRINTABLE = /^[!-~]$/

/** A key combination as the drivers take it: the modifiers held, then one key. */
export type KeyCombo = { modifiers: ModifierKey[]; key: string }

/**
 * Reads "ctrl+shift+t", "Enter" or "alt+f4" into a combination; throws a message an agent can
 * act on when a name is unknown. Letters are lower case: "ctrl+T" is "ctrl+t" (hold shift for
 * a capital). "+" itself is "plus".
 */
export function parseKeys(input: string): KeyCombo {
  const parts = input
    .trim()
    .split(/\s*\+\s*/)
    .map((part) => part.trim())
  if (parts.length === 0 || parts.some((part) => part === '')) {
    throw new Error(`"${input}" is not a key. Use names such as "enter", "ctrl+c" or "alt+tab".`)
  }
  const names = parts.map((part) => {
    const lower = part.toLowerCase()
    const name = Object.hasOwn(ALIASES, lower) ? ALIASES[lower as keyof typeof ALIASES] : lower
    if (NAMED.has(name) || (name.length === 1 && PRINTABLE.test(name))) return name
    throw new Error(
      `"${part}" is not a key name. Use enter, tab, escape, backspace, delete, space, up, down, left, right, home, end, pageup, pagedown, f1-f24, a letter, a digit or a character, with ctrl, shift, alt or meta.`,
    )
  })
  const key = names.at(-1)!
  const modifiers: ModifierKey[] = []
  for (const name of names.slice(0, -1)) {
    if (!(MODIFIER_KEYS as readonly string[]).includes(name)) {
      throw new Error(`"${name}" cannot be held. Only ctrl, shift, alt and meta can come before +.`)
    }
    if (!modifiers.includes(name as ModifierKey)) modifiers.push(name as ModifierKey)
  }
  return { modifiers, key }
}

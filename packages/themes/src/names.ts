/**
 * Every colour of a theme by its name. A theme file sets any of them under `colors`; what it does
 * not set is derived (derive.ts), and css.ts says which of the interface's tokens each one is.
 */

/**
 * How a colour is checked: text sits on a `surface`, so that one is solid; `body` text reads at
 * 4.5 where it sits, `off` text at 3.5, `quiet` things and controls at 3; `terminal` words read on
 * the terminal's own ground, `code` words on code, changed lines and the page; `free` may be
 * see-through and is not checked.
 */
export type ColourKind =
  | 'surface'
  | 'body'
  | 'quiet'
  | 'off'
  | 'code'
  | 'code-quiet'
  | 'terminal'
  | 'terminal-quiet'
  | 'label'
  | 'free'

export const COLOURS = {
  // Surfaces, from the back to the front.
  sidebar: ['surface', 'The sidebar and the window around the page.'],
  card: ['surface', 'Cards on the page.'],
  prompt: ['surface', 'The prompt bar.'],
  tray: ['surface', 'The strip under the prompt bar and beside cards.'],
  menu: ['surface', 'Menus, popovers and tooltips.'],
  'menu-tray': ['surface', 'The quieter part of a menu.'],
  selected: ['surface', 'The chosen row in the sidebar.'],
  bubble: ['surface', 'What the person wrote, in a chat.'],
  code: ['surface', 'Code blocks, diffs and diagrams.'],
  well: ['surface', 'Quiet areas set into a card.'],
  // Fills and lines.
  overlay: ['free', 'What a hover or a hairline is tinted with, at a few percent.'],
  hover: ['free', 'A row or button under the pointer.'],
  fill: ['free', 'Tracks of meters and small fills.'],
  'fill-strong': ['free', 'A switch that is off.'],
  raised: ['free', 'Small raised parts on a fill.'],
  knob: ['free', 'The knob of a switch and of the effort control.'],
  picture: ['free', 'Behind a person’s picture until it has loaded.'],
  line: ['free', 'Hairlines inside cards and menus.'],
  edge: ['free', 'The edge around cards.'],
  'prompt-edge': ['free', 'The edge around the prompt bar.'],
  outline: ['free', 'Empty checkboxes and dashed outlines.'],
  frame: [
    'free',
    'A line around the page, the open tab, bubbles and the chosen row; none by itself.',
  ],
  scrim: ['free', 'What dims the window behind a dialog.'],
  // Text.
  'text-strong': ['body', 'The chosen row’s words and other strong text.'],
  'text-soft': ['body', 'Secondary text.'],
  'text-faint': ['body', 'Hints, times and labels.'],
  'text-off': ['off', 'Things that cannot be used now, and the numbers beside lines of code.'],
  // The chats' bands on New chat, from the one at the prompt bar outwards.
  'band-1': ['free', 'The band at the prompt bar.'],
  'band-2': ['free', 'The next one out.'],
  'band-3': ['free', 'The one in the middle.'],
  'band-4': ['free', 'The fourth.'],
  'band-5': ['free', 'The outermost band.'],
  'band-light': ['free', 'The brightest light on them; on a light look the ink of their words.'],
  // What is pressed.
  'accent-hover': ['free', 'The accent under the pointer.'],
  'on-accent': ['label', 'Words on the accent.'],
  'ink-hover': ['free', 'A button in the text’s colour under the pointer.'],
  'on-ink': ['label', 'The mark on a button in the text’s colour.'],
  focus: ['quiet', 'The ring around what has the keyboard.'],
  selection: ['free', 'Selected text.'],
  // What a state is.
  attention: ['quiet', 'What waits for the person.'],
  warning: ['body', 'Warnings.'],
  error: ['body', 'Errors.'],
  added: ['body', 'Added lines and what went well.'],
  removed: ['body', 'Removed lines.'],
  'added-fill': ['free', 'Behind an added line.'],
  'removed-fill': ['free', 'Behind a removed line.'],
  // Code.
  'code-keyword': ['code', 'if, return, const.'],
  'code-string': ['code', 'Text in quotes.'],
  'code-number': ['code', 'Numbers, true and false.'],
  'code-type': ['code', 'Types, classes and tags.'],
  'code-function': ['code', 'Functions.'],
  'code-property': ['code', 'Properties.'],
  'code-attribute': ['code', 'Attributes.'],
  'code-escape': ['code', 'Patterns and escapes.'],
  'code-punctuation': ['code-quiet', 'Brackets and operators.'],
  'code-comment': ['code', 'Comments.'],
  // The terminal.
  terminal: ['surface', 'The terminal’s ground; by itself the panel’s.'],
  'terminal-text': ['terminal', 'Its words.'],
  'terminal-cursor': ['terminal-quiet', 'Its cursor.'],
  'terminal-selection': ['free', 'Selected text in it.'],
  'terminal-black': ['free', 'ANSI black, used as a ground.'],
  'terminal-red': ['terminal', 'ANSI red.'],
  'terminal-green': ['terminal', 'ANSI green.'],
  'terminal-yellow': ['terminal', 'ANSI yellow.'],
  'terminal-blue': ['terminal', 'ANSI blue.'],
  'terminal-magenta': ['terminal', 'ANSI magenta.'],
  'terminal-cyan': ['terminal', 'ANSI cyan.'],
  'terminal-white': ['terminal-quiet', 'ANSI white.'],
  'terminal-bright-black': ['terminal-quiet', 'ANSI bright black, often comments.'],
  'terminal-bright-red': ['terminal', 'ANSI bright red.'],
  'terminal-bright-green': ['terminal', 'ANSI bright green.'],
  'terminal-bright-yellow': ['terminal', 'ANSI bright yellow.'],
  'terminal-bright-blue': ['terminal', 'ANSI bright blue.'],
  'terminal-bright-magenta': ['terminal', 'ANSI bright magenta.'],
  'terminal-bright-cyan': ['terminal', 'ANSI bright cyan.'],
  'terminal-bright-white': ['terminal-quiet', 'ANSI bright white.'],
  // Makers' marks where they are drawn as a plain colour.
  'mark-anthropic': ['quiet', 'Anthropic’s mark.'],
  'mark-grok': ['quiet', 'Grok’s mark.'],
} as const satisfies Record<string, readonly [ColourKind, string]>

export type ColourName = keyof typeof COLOURS
export const COLOUR_NAMES = Object.keys(COLOURS) as ColourName[]
export const kindOf = (name: ColourName): ColourKind => COLOURS[name][0]
export const isColourName = (name: string): name is ColourName => Object.hasOwn(COLOURS, name)

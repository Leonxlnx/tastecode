/**
 * A theme as the interface's own tokens: one style sheet with a part for each look, laid over the
 * app's stylesheets. The app's own look needs none, so with it nothing here is on the page.
 *
 * Every value is read as a colour, a number or a font's name and written out again; nothing of a
 * theme's file reaches the sheet as it stands.
 */
import type { Theme, ThemeLook } from '@harness/contracts'
import { channels, hex, parseColour } from './color.js'
import { deriveTheme, WORD_TINT, type ThemeColours } from './derive.js'
import type { ColourName } from './names.js'

/** What a look of a theme paints with. */
export type ThemePaint = {
  look: ThemeLook
  colours: ThemeColours
  fonts: { interface?: string | undefined; code?: string | undefined }
  corners?: number | undefined
  grain?: number | undefined
}

/** A theme's look worked out, or nothing when it has no such look. */
export function paintOf(theme: Theme, look: ThemeLook): ThemePaint | undefined {
  const side = theme.sides[look]
  if (!side) return undefined
  return {
    look,
    colours: deriveTheme(look, side).colours,
    fonts: theme.fonts,
    corners: theme.corners,
    grain: theme.grain,
  }
}

type Key = keyof ThemeColours
/** A token's value: a colour's name, its three channels, or a line made from colours. */
type Value = Key | { channels: Key } | { css: (colour: (key: Key) => string) => string }

/** Which of the interface's tokens a theme sets, and to what. */
type TokenTable = Readonly<Record<string, Value>>

const at = (key: Key, percent: number): Value => ({
  css: (colour) => `color-mix(in srgb, ${colour(key)} ${percent}%, transparent)`,
})
const rgb = (key: Key): Value => ({ channels: key })

const ROOT = {
  '--bg': 'base',
  '--bg-prompt': 'prompt',
  '--bg-queue': 'menu',
  '--bg-rail': 'sidebar',
  '--bg-rail-tint': 'sidebar',
  '--bg-shelf': 'tray',
  '--surface': 'card',
  '--surface-2': 'menu',
  '--surface-3': 'selected',
  '--text': 'text',
  '--text-2': 'text-soft',
  '--text-3': 'text-faint',
  '--line': 'edge',
  '--line-strong': 'outline',
  '--light': 'text',
  '--on-light': 'on-ink',
  '--attention': 'attention',
  '--running': 'text-soft',
  '--success': 'added',
  '--warning': 'warning',
  '--error': 'error',
  '--effort': 'accent',
  '--file-reference': 'accent',
  '--focus-ring-color': 'focus',
  '--mark-anthropic': 'mark-anthropic',
  '--mark-grok': 'mark-grok',
  '--chrome-border': 'edge',
  '--chrome-recessed': 'sidebar',
  '--control-hover': 'selected',
  '--titlebar-bg': 'sidebar',
  '--titlebar-symbol': 'text',
  '--composer-danger': 'warning',
  '--composer-design-border-active': 'outline',
  '--composer-design-prompt-border': 'outline',
  '--composer-on-orb': 'on-ink',
  '--composer-orb': 'text',
  '--composer-placeholder': 'text-faint',
  '--composer-review': 'accent',
  '--composer-stop': 'fill-strong',
  '--queue-action': 'text-faint',
  '--queue-hover': 'selected',
  '--queue-line': 'edge',
  '--queue-text': 'text',

  '--yl-ground': 'sidebar',
  '--yl-paper': 'card',
  '--yl-edge': 'edge',
  '--yl-soft': 'hover',
  '--yl-faint': 'text-off',
  '--yl-fg': rgb('overlay'),
  '--yl-ink-rgb': rgb('text'),
  '--yl-ink-17': rgb('text-strong'),
  '--yl-ink-hover': 'ink-hover',
  '--yl-on-ink': 'on-ink',
  '--yl-scrim': 'scrim',
  '--yl-add': 'added',
  '--yl-add-rgb': rgb('added'),
  '--yl-del': 'removed',
  '--yl-del-rgb': rgb('removed'),
  '--yl-error': 'error',
  '--yl-warn': 'warning',
  '--yl-warn-2': 'warning',
  '--yl-warn-3': 'warning',
  '--yl-warn-fill': 'warning',
  '--yl-warn-rgb': rgb('warning'),

  // The chats' bands on New chat (apps/ui/src/features/home/palette.ts mixes their tones).
  '--home-1': 'band-1',
  '--home-2': 'band-2',
  '--home-3': 'band-3',
  '--home-4': 'band-4',
  '--home-5': 'band-5',
  '--home-light': 'band-light',

  // What the stylesheets write as a fixed pair of colours and give a theme by name:
  // `var(--th-line, light-dark(...))`. Nothing else sets these.
  // The same bands' colours away from New chat, where the app's own look has none.
  '--th-band-1': 'band-1',
  '--th-band-2': 'band-2',
  '--th-band-3': 'band-3',
  '--th-band-4': 'band-4',
  '--th-band-5': 'band-5',
  '--th-frame': 'frame',
  // Where the theme draws lines around things, the one that is open or chosen has the accent's.
  '--th-frame-on': {
    css: (colour) => (parseColour(colour('frame'))!.a > 0 ? colour('accent') : 'transparent'),
  },
  '--th-bubble': 'bubble',
  '--th-link': 'accent',
  '--th-mark': 'attention',
  '--th-added-fill': 'added-fill',
  '--th-removed-fill': 'removed-fill',
  // The words that changed inside such a line (derive.ts holds the code's colours to them).
  '--th-added-word': at('added', WORD_TINT),
  '--th-removed-word': at('removed', WORD_TINT),
  '--th-prompt-edge': 'prompt-edge',
  '--th-prompt-tray': 'tray',
  '--th-code': 'code',
  '--th-well': 'well',
  // Behind the terminal's own picture, which ends a little before its panel does.
  '--th-terminal': 'terminal',
  '--th-hover': 'hover',
  '--th-selected': 'selected',
  '--th-fill': 'fill',
  '--th-fill-strong': 'fill-strong',
  '--th-raised': 'raised',
  '--th-knob': 'knob',
  '--th-picture': 'picture',
  '--th-line': 'line',
  '--th-edge': 'edge',
  '--th-outline': 'outline',
  '--th-text': 'text',
  '--th-text-faint': 'text-faint',
  '--th-selection': 'selection',
  '--th-action': 'accent',
  '--th-action-hover': 'accent-hover',
  '--th-on-action': 'on-accent',
  '--th-error': 'error',
  '--th-added': 'added',
  '--th-removed': 'removed',
  '--th-wash': rgb('base'),
  '--th-code-keyword': 'code-keyword',
  '--th-code-string': 'code-string',
  '--th-code-number': 'code-number',
  '--th-code-type': 'code-type',
  '--th-code-function': 'code-function',
  '--th-code-property': 'code-property',
  '--th-code-attribute': 'code-attribute',
  '--th-code-escape': 'code-escape',
  '--th-code-punctuation': 'code-punctuation',
  '--th-code-comment': 'code-comment',
} satisfies TokenTable

const SHELL = {
  '--nd-main-bg': 'base',
  '--nd-surface': 'base',
  '--nd-card-edge': 'line',
  '--nd-line': 'line',
  '--nd-row-hover': 'hover',
  '--nd-active-bg': 'selected',
  '--nd-active-text': 'text-strong',
  '--nd-text': 'text',
  '--nd-text-2': 'text-soft',
  '--nd-text-3': 'text-faint',
  '--nd-accent': 'accent',
  '--nd-bar': 'text-strong',
  '--nd-top-name': 'text',
  '--nd-top-chevron': 'text-faint',
  '--nd-effort-track': 'selected',
  '--nd-effort-level': 'text-faint',
  '--nd-effort-version': 'text-strong',
  '--nd-effort-line': 'line',
  '--nd-effort-tick': at('text', 22),
  '--nd-effort-tick-fill': at('on-accent', 30),
  '--nd-effort-tick-thumb': at('on-accent', 45),
  '--nd-effort-fill-a': 'accent',
  '--nd-effort-fill-b': 'accent',
  '--yl-card-line': 'line',
  '--yl-code-bg': 'code',
  '--yl-menu-tray': 'menu-tray',
  '--yl-menu-edge': 'edge',
  '--yl-menu-line': 'line',
} satisfies TokenTable

const DARK_SHELL = {
  '--nd-rail-bg': 'sidebar',
  '--yl-card-edge': { css: (colour) => `0 0 0 0.5px ${colour('edge')}` },
} satisfies TokenTable
const LIGHT_SHELL = {
  '--yl-card-edge': {
    css: (colour) =>
      `0 0 0 0.5px ${colour('edge')}, 0 1px 1.5px rgb(0 0 0 / 4%), 0 2px 6px -2px rgb(0 0 0 / 6%)`,
  },
} satisfies TokenTable

/** Everything that floats over the page. */
const MENU = {
  '--yl-paper': 'menu',
  '--nd-main-bg': 'menu',
  '--yl-menu-tray': 'menu-tray',
  '--yl-menu-edge': 'edge',
} satisfies TokenTable
const MENUS =
  ':is(.nd-tip, .yl-dd, .yl-mpi, .yl-slash__side, .yl-chats__ghost, .yl-mp__ghost, .yl-browser__agent, .yl-goto, .yl-thread__jump, .yl-vis__readout)'

/** The prompt bar keeps its design; a theme gives it colours only (its edge and tray by name above). */
const PROMPT = {
  '--yl-paper': 'prompt',
  '--yl-chat-hint': 'text-faint',
} satisfies TokenTable

/** The app's own radii, without and with the browser's squircles (desktop.css). */
const RADII = { plain: [8, 18], squircle: [12, 26] } as const

const FONT_FALLBACK = {
  interface:
    "ui-sans-serif, system-ui, -apple-system, 'Segoe UI Variable Text', 'Segoe UI', sans-serif",
  code: "'Geist Mono Variable', 'Cascadia Code', ui-monospace, monospace",
} as const

/** A font as CSS takes it. The name was checked to hold letters, digits and spaces (schema.ts). */
export const fontStack = (kind: keyof typeof FONT_FALLBACK, name: string) =>
  `"${name.replace(/[^\p{L}\p{N} ._+&-]/gu, '')}", ${FONT_FALLBACK[kind]}`

function block(selector: string, lines: readonly string[]): string {
  return `${selector} {\n${lines.map((line) => `  ${line};\n`).join('')}}\n`
}

function tokens(map: TokenTable, colours: ThemeColours): string[] {
  const solid = (key: Key) => parseColour(colours[key])!
  return Object.entries(map).map(([token, value]) => {
    if (typeof value === 'string') return `${token}: ${hex(solid(value))}`
    if ('channels' in value) return `${token}: ${channels(solid(value.channels))}`
    return `${token}: ${value.css((key) => hex(solid(key)))}`
  })
}

const px = (value: number) => `${Math.round(value * 100) / 100}px`

/** One look's part of the sheet. */
function sideCss({ look, colours, fonts, corners, grain }: ThemePaint): string {
  // Each attribute said again weighs more than the app's own rules, whichever file loads last.
  const root = `:root[data-theme='${look}'][data-theme][data-theme]`
  const shell = `:root[data-theme='${look}'] .nd.nd.nd`
  const prompt = `${shell} .yl-chat`
  const words: string[] = tokens(ROOT, colours)
  // A theme is written in one family: the one its titles have, unless it brings its own. The prompt
  // bar keeps the app's letters then, as it keeps its shape.
  words.push(
    `--font-ui: ${fonts.interface ? fontStack('interface', fonts.interface) : 'var(--font-geist)'}`,
  )
  if (fonts.code) {
    words.push(`--font-mono: ${fontStack('code', fonts.code)}`)
    words.push(`--th-code-font: ${fontStack('code', fonts.code)}`)
  }
  const round = corners === undefined || corners === 1 ? undefined : corners
  if (round !== undefined) words.push(`--th-round: ${Math.round(round * 100) / 100}`)
  if (grain !== undefined && grain !== 1)
    words.push(`--home-grain: ${Math.round(grain * 100) / 100}`)
  const start = `:root[data-theme='${look}']:not([data-material])`
  const parts = [
    // Before the interface has started, the window is the theme's own ground.
    block(`${start}, ${start} body`, [`background: ${hex(parseColour(colours.sidebar)!)}`]),
    block(root, words),
    block(shell, [
      ...tokens(SHELL, colours),
      ...tokens(look === 'dark' ? DARK_SHELL : LIGHT_SHELL, colours),
    ]),
    // A light window over Mica keeps the sidebar tinted, not solid (desktop.css does it from the
    // ground's colour above).
    ...(look === 'light'
      ? [
          block(`:root[data-theme='light'][data-material='none'] .nd.nd.nd`, [
            `--nd-rail-bg: ${hex(parseColour(colours.sidebar)!)}`,
          ]),
        ]
      : []),
    block(`${shell} ${MENUS}`, tokens(MENU, colours)),
    block(`:root[data-theme='${look}'] ${MENUS}`, tokens(MENU, colours)),
    block(prompt, [
      ...tokens(PROMPT, colours),
      ...(fonts.interface ? [] : ['--font-ui: var(--font-system)']),
    ]),
    // On the root alone: everything takes it over, and no element is asked for it one by one.
    block(`:root[data-theme='${look}']::selection`, [
      `background-color: ${hex(parseColour(colours.selection)!)}`,
    ]),
  ]
  if (round !== undefined) {
    const radii = ([control, panel]: readonly [number, number], factor: number) => [
      `--yl-r-control: ${px(control * factor)}`,
      `--yl-r-panel: ${px(panel * factor)}`,
    ]
    const squircle = '@supports (corner-shape: squircle)'
    parts.push(
      block(shell, radii(RADII.plain, round)),
      block(prompt, radii(RADII.plain, 1)),
      `${squircle} {\n${block(shell, radii(RADII.squircle, round))}${block(prompt, radii(RADII.squircle, 1))}}\n`,
    )
  }
  return parts.join('')
}

/** The whole sheet for the looks that use a theme; empty when both are the app's own. */
export const themeCss = (paints: readonly (ThemePaint | undefined)[]): string =>
  paints.map((paint) => (paint ? sideCss(paint) : '')).join('')

/** The tokens a theme sets, for the tests that hold them to the app's stylesheets. */
export const THEME_TOKENS = {
  root: [
    ...Object.keys(ROOT),
    '--font-ui',
    '--font-mono',
    '--th-code-font',
    '--th-round',
    '--home-grain',
  ],
  shell: [...Object.keys({ ...SHELL, ...DARK_SHELL }), '--yl-r-control', '--yl-r-panel'],
  menu: Object.keys(MENU),
  prompt: Object.keys(PROMPT),
} satisfies Record<string, readonly string[]>

/** The terminal's colours, in the names its engine takes. */
export function terminalColours(colours: ThemeColours) {
  const one = (name: ColourName) => colours[name]
  return {
    background: one('terminal'),
    foreground: one('terminal-text'),
    cursor: one('terminal-cursor'),
    cursorAccent: one('terminal'),
    selectionBackground: one('terminal-selection'),
    black: one('terminal-black'),
    red: one('terminal-red'),
    green: one('terminal-green'),
    yellow: one('terminal-yellow'),
    blue: one('terminal-blue'),
    magenta: one('terminal-magenta'),
    cyan: one('terminal-cyan'),
    white: one('terminal-white'),
    brightBlack: one('terminal-bright-black'),
    brightRed: one('terminal-bright-red'),
    brightGreen: one('terminal-bright-green'),
    brightYellow: one('terminal-bright-yellow'),
    brightBlue: one('terminal-bright-blue'),
    brightMagenta: one('terminal-bright-magenta'),
    brightCyan: one('terminal-bright-cyan'),
    brightWhite: one('terminal-bright-white'),
  }
}

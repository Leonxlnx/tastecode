/**
 * A whole theme from three colours: `base` (the page), `text` and `accent`. Every other colour is
 * a step from them in OKLCH, the steps measured from the app's own look, so a theme keeps its
 * proportions: how far a card lifts off the page, how quiet a hairline is. Words are then moved in
 * lightness until they read where they sit; a value the theme chose itself is moved too, and named.
 *
 * Pure, and the only place this happens: the interface draws from it, the server tells an agent
 * what it corrected from it, an editor previews with it.
 */
import type { ThemeLook } from '@harness/contracts'
import { contrast, fromLch, hex, over, parseColour, readable, toLch, type Rgb } from './color.js'
import { COLOUR_NAMES, kindOf, type ColourName } from './names.js'

export type ThemeSeeds = {
  base: string
  text: string
  accent: string
  /** Colours set by name; a name this engine does not know is ignored (schema.ts reports it). */
  colours?: Readonly<Record<string, string>> | undefined
}

export type Correction = {
  /** `base`, `text`, `accent` or a colour's name. */
  key: string
  from: string
  to: string
  reason: string
}

export type ThemeColours = Record<'base' | 'text' | 'accent' | ColourName, string>
export type DerivedTheme = { look: ThemeLook; colours: ThemeColours; corrections: Correction[] }

/** Contrast every body word reaches on its surface, and every quiet word and control. */
export const BODY = 4.5
export const QUIET = 3

/** How far each surface is from the page, in OKLCH lightness: the app's own steps. */
const STEPS = {
  dark: {
    sidebar: -0.047,
    tray: 0.018,
    code: 0.041,
    well: 0.016,
    card: 0.041,
    'menu-tray': 0.027,
    menu: 0.053,
    selected: 0.07,
    edge: 0.083,
    raised: 0.09,
    picture: 0.119,
    'fill-strong': 0.15,
    outline: 0.17,
    'terminal-black': 0.164,
  },
  light: {
    sidebar: -0.033,
    tray: -0.059,
    code: -0.02,
    well: -0.026,
    card: 0.02,
    'menu-tray': -0.059,
    menu: 0.02,
    selected: -0.072,
    edge: -0.102,
    raised: 0.02,
    picture: -0.72,
    'fill-strong': -0.12,
    outline: -0.18,
    'terminal-black': -0.76,
  },
} as const

/** The hues that carry a meaning, with the app's own lightness and colour per look. */
const HUES = {
  dark: {
    warning: [0.769, 0.137, 78],
    error: [0.707, 0.151, 27],
    added: [0.728, 0.138, 154],
    removed: [0.693, 0.158, 27],
    'terminal-red': [0.693, 0.158, 27],
    'terminal-green': [0.728, 0.138, 154],
    'terminal-yellow': [0.769, 0.137, 78],
    'terminal-blue': [0.724, 0.122, 260],
    'terminal-magenta': [0.734, 0.145, 306],
    'terminal-cyan': [0.763, 0.095, 202],
    'terminal-bright-red': [0.745, 0.131, 27],
    'terminal-bright-green': [0.791, 0.128, 155],
    'terminal-bright-yellow': [0.825, 0.126, 81],
    'terminal-bright-blue': [0.784, 0.097, 260],
    'terminal-bright-magenta': [0.794, 0.114, 308],
    'terminal-bright-cyan': [0.818, 0.084, 201],
    'mark-anthropic': [0.672, 0.131, 39],
    'mark-grok': [0.664, 0.142, 287],
  },
  light: {
    warning: [0.55, 0.12, 76],
    error: [0.548, 0.18, 29],
    added: [0.55, 0.126, 151],
    removed: [0.568, 0.162, 29],
    'terminal-red': [0.568, 0.162, 29],
    'terminal-green': [0.55, 0.126, 151],
    'terminal-yellow': [0.56, 0.117, 78],
    'terminal-blue': [0.521, 0.161, 261],
    'terminal-magenta': [0.534, 0.175, 309],
    'terminal-cyan': [0.546, 0.086, 202],
    'terminal-bright-red': [0.585, 0.17, 29],
    'terminal-bright-green': [0.565, 0.134, 152],
    'terminal-bright-yellow': [0.57, 0.12, 79],
    'terminal-bright-blue': [0.579, 0.161, 261],
    'terminal-bright-magenta': [0.59, 0.172, 309],
    'terminal-bright-cyan': [0.555, 0.09, 204],
    'mark-anthropic': [0.6, 0.137, 39],
    'mark-grok': [0.52, 0.19, 281],
  },
} as const satisfies Record<ThemeLook, Record<string, readonly [number, number, number]>>

/** Code's hues beside the keyword, which is the accent's own. Pulled a little toward it. */
const CODE = {
  'code-string': 153,
  'code-number': 260,
  'code-type': 207,
  'code-attribute': 293,
  'code-escape': 349,
} as const

const SOLID_SURFACES = [
  'sidebar',
  'card',
  'prompt',
  'tray',
  'menu',
  'menu-tray',
  'selected',
  'code',
  'well',
] as const satisfies readonly ColourName[]

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** The shorter way round the circle, `share` of it. */
const towards = (from: number, to: number, share: number) =>
  (from + ((((to - from) % 360) + 540) % 360) * share - 180 * share + 360) % 360

function mix(a: Rgb, b: Rgb, share: number): Rgb {
  const [x, y] = [toLch(a), toLch(b)]
  const flat = (one: typeof x) => {
    const at = (one.h * Math.PI) / 180
    return [one.l, one.c * Math.cos(at), one.c * Math.sin(at)] as const
  }
  const [p, q] = [flat(x), flat(y)]
  const [l, u, v] = p.map((value, i) => value + (q[i]! - value) * share) as [number, number, number]
  return fromLch({ l, c: Math.hypot(u, v), h: ((Math.atan2(v, u) * 180) / Math.PI + 360) % 360 })
}

const written = (all: Record<keyof ThemeColours, Rgb>): ThemeColours =>
  Object.fromEntries(
    Object.entries(all).map(([name, colour]) => [name, hex(colour)]),
  ) as ThemeColours

const alpha = (colour: Rgb, a: number): Rgb => ({ ...colour, a })
const ratio = (value: number) => (Math.floor(value * 10) / 10).toFixed(1)

export function deriveTheme(look: ThemeLook, seeds: ThemeSeeds): DerivedTheme {
  const dark = look === 'dark'
  const corrections: Correction[] = []
  const set: Partial<Record<ColourName, Rgb>> = {}
  for (const name of COLOUR_NAMES) {
    const own =
      seeds.colours && Object.hasOwn(seeds.colours, name) ? seeds.colours[name] : undefined
    const colour = parseColour(own)
    if (colour) set[name] = colour
  }
  const corrected = (key: string, from: Rgb, to: Rgb, reason: string) => {
    if (hex(from) !== hex(to)) corrections.push({ key, from: hex(from), to: hex(to), reason })
  }

  // ── the page ──
  const asked = alpha(parseColour(seeds.base) ?? parseColour(dark ? '#131313' : '#ffffff')!, 1)
  const at = toLch(asked)
  const base = dark
    ? at.l > 0.45
      ? fromLch({ ...at, l: 0.45 })
      : asked
    : at.l < 0.7
      ? fromLch({ ...at, l: 0.7 })
      : asked
  corrected(
    'base',
    asked,
    base,
    dark
      ? 'Too light for a dark look: words on the cards above it could not be read.'
      : 'Too dark for a light look: words on the cards above it could not be read.',
  )
  const page = toLch(base)

  // ── surfaces ──
  // Below the app's own black, equal steps no longer look equal: they start a little above it.
  const from = dark ? Math.max(page.l, 0.15) : page.l
  const step = (by: number): Rgb => {
    const l = clamp((by < 0 ? page.l : from) + by, 0, 1)
    const c = dark
      ? page.c * clamp(Math.sqrt(l / Math.max(page.l, 0.05)), 0.6, 1.35)
      : page.c * clamp(1 + (page.l - l) * 4, 0.4, 2)
    return fromLch({ l, c, h: page.h })
  }
  const steps = STEPS[look]
  const own = <T extends ColourName>(name: T, derived: Rgb) => set[name] ?? derived

  const solid = (name: ColourName, derived: Rgb): Rgb => {
    const chosen = set[name]
    if (!chosen) return derived
    if (chosen.a === 1) return chosen
    const flat = over(chosen, base)
    corrected(name, chosen, flat, 'Words sit on it, so it cannot be see-through.')
    return flat
  }
  const card = solid('card', step(steps.card))
  // What follows a card the theme chose follows it again once that one is settled.
  const followsCard = (name: ColourName) =>
    Boolean(set.card) && !set[name] && (name === 'prompt' || (name === 'menu' && !dark))
  const surfaces = {
    sidebar: solid('sidebar', step(steps.sidebar)),
    card,
    prompt: solid('prompt', card),
    tray: solid('tray', step(steps.tray)),
    menu: solid('menu', followsCard('menu') ? card : step(steps.menu)),
    'menu-tray': solid('menu-tray', step(steps['menu-tray'])),
    selected: solid('selected', step(steps.selected)),
    code: solid('code', step(steps.code)),
    well: solid('well', step(steps.well)),
  }

  // ── text ──
  const derivedGrounds = [
    base,
    ...SOLID_SURFACES.filter((name) => !set[name] && !followsCard(name)).map(
      (name) => surfaces[name],
    ),
  ]
  const wantedText = alpha(parseColour(seeds.text) ?? parseColour(dark ? '#e6e6e7' : '#1f1f22')!, 1)
  const text = readable(wantedText, derivedGrounds, BODY)
  corrected(
    'text',
    wantedText,
    text,
    `It read at ${ratio(Math.min(...derivedGrounds.map((one) => contrast(wantedText, one))))} to 1 on this base; text needs ${BODY}.`,
  )
  // A surface the theme chose gives way to the text, which has to read on all of them.
  for (const name of SOLID_SURFACES) {
    const chosen = set[name]
    if (!chosen) continue
    const before = surfaces[name]
    if (contrast(text, before) >= BODY) continue
    const start = toLch(before)
    let fixed = base
    for (let share = 0.02; share < 1; share += 0.02) {
      const next = fromLch({ ...start, l: start.l + (page.l - start.l) * share })
      if (contrast(text, parseColour(hex(next))!) < BODY) continue
      fixed = next
      break
    }
    corrected(
      name,
      before,
      fixed,
      `Text read at ${ratio(contrast(text, before))} to 1 on it; text needs ${BODY}.`,
    )
    surfaces[name] = fixed
  }
  for (const name of ['prompt', 'menu'] as const)
    if (followsCard(name)) surfaces[name] = surfaces.card
  const grounds = [base, ...SOLID_SURFACES.map((name) => surfaces[name])]
  const reading = [base, surfaces.sidebar, surfaces.card, surfaces.prompt, surfaces.menu]

  /** A colour of the theme's own kept to its contrast (and named when moved), or a derived one. */
  const word = (name: ColourName, derived: Rgb, on: readonly Rgb[], least: number): Rgb => {
    const chosen = set[name]
    if (!chosen) return readable(derived, on, least)
    const flat = chosen.a === 1 ? chosen : over(chosen, base)
    const fixed = readable(flat, on, least)
    corrected(
      name,
      chosen,
      fixed,
      `It read at ${ratio(Math.min(...on.map((one) => contrast(flat, one))))} to 1 where it sits; it needs ${least}.`,
    )
    return fixed
  }

  const ink = toLch(text)
  const strong = fromLch({ ...ink, l: clamp(ink.l + (dark ? 0.042 : -0.031), 0, 1) })
  const soft = word('text-soft', mix(base, text, dark ? 0.677 : 0.62), reading, BODY)
  const faint = word('text-faint', mix(base, text, dark ? 0.47 : 0.48), reading, QUIET)
  const overlay = own(
    'overlay',
    fromLch({ l: dark ? 0.985 : 0.12, c: Math.min(ink.c, dark ? 0.02 : 0.03), h: ink.h }),
  )

  // ── what is pressed ──
  const wantedAccent = alpha(parseColour(seeds.accent) ?? text, 1)
  const accent = readable(wantedAccent, reading, QUIET)
  corrected(
    'accent',
    wantedAccent,
    accent,
    `It read at ${ratio(Math.min(...reading.map((one) => contrast(wantedAccent, one))))} to 1 on this base; controls need ${QUIET}.`,
  )
  const hue = toLch(accent)
  const deep = fromLch({ l: 0.17, c: Math.min(hue.c, 0.03), h: hue.h })
  const white = parseColour('#ffffff')!
  const onAccentDerived =
    contrast(white, accent) >= (dark ? 6 : BODY) || contrast(deep, accent) < BODY ? white : deep
  const onAccent = word('on-accent', onAccentDerived, [accent], BODY)
  // Under the pointer a pale accent dims and any other moves away from its words.
  const lift = (by: number) => fromLch({ ...hue, l: clamp(hue.l + by, 0, 1) })
  const away = toLch(onAccent).l < hue.l ? 0.045 : -0.045
  const accentHover = own(
    'accent-hover',
    hue.l > 0.85 && contrast(onAccent, lift(-0.054)) >= BODY ? lift(-0.054) : lift(away),
  )
  const inkHover = own(
    'ink-hover',
    fromLch({ ...ink, l: clamp(ink.l + (dark ? -0.054 : 0.094), 0, 1) }),
  )
  const onInk = word('on-ink', dark ? base : surfaces.card, [text], BODY)

  // Selected text keeps its colour, so what lies under it stays light enough to read it.
  const selectionDerived = () => {
    for (let a = dark ? 0.34 : 0.24; a > 0.08; a -= 0.02) {
      const one = alpha(accent, Math.round(a * 100) / 100)
      if (grounds.every((ground) => contrast(text, over(one, ground)) >= BODY)) return one
    }
    return alpha(accent, 0.08)
  }

  // ── code ──
  const codeGrounds = [base, surfaces.code]
  const coloured = hue.c >= 0.03
  const lightness = dark ? 0.775 : 0.5
  const depth = clamp(hue.c, 0.06, 0.12)
  const codeWord = (name: keyof typeof CODE) =>
    word(
      name,
      fromLch({
        l: lightness,
        c: name === 'code-type' ? depth * 0.8 : depth,
        h: coloured ? towards(CODE[name], hue.h, 0.2) : CODE[name],
      }),
      codeGrounds,
      BODY,
    )
  const codeWords = Object.fromEntries(
    (Object.keys(CODE) as (keyof typeof CODE)[]).map((name) => [name, codeWord(name)]),
  ) as Record<keyof typeof CODE, Rgb>

  // ── the terminal ──
  const wantedTerminal = solid('terminal', dark ? base : surfaces.card)
  // Its own words are moved to it, so any ground works as long as something can read there.
  const terminal = wantedTerminal
  const onTerminal = (name: ColourName, derived: Rgb) =>
    word(name, derived, [terminal], kindOf(name) === 'terminal' ? BODY : QUIET)
  const hues = HUES[look]
  const meaning = (name: keyof (typeof HUES)['dark']): Rgb => {
    const [l, c, h] = hues[name]
    return fromLch({ l, c, h })
  }

  const out = {
    ...surfaces,
    overlay,
    hover: own('hover', dark ? alpha(overlay, 0.06) : step(-0.033)),
    fill: own('fill', dark ? alpha(overlay, 0.1) : step(-0.072)),
    'fill-strong': own('fill-strong', step(steps['fill-strong'])),
    raised: own('raised', dark ? step(steps.raised) : surfaces.card),
    knob: own('knob', dark ? strong : surfaces.card),
    picture: own('picture', step(steps.picture)),
    line: own('line', dark ? alpha(overlay, 0.06) : step(-0.052)),
    edge: own('edge', step(steps.edge)),
    'prompt-edge': own('prompt-edge', own('edge', step(steps.edge))),
    outline: own('outline', step(steps.outline)),
    scrim: own(
      'scrim',
      dark ? { r: 0, g: 0, b: 0, a: 0.5 } : alpha(fromLch({ l: 0.18, c: 0.01, h: page.h }), 0.22),
    ),
    'text-strong': word('text-strong', strong, grounds, BODY),
    'text-soft': soft,
    'text-faint': faint,
    'text-off': own('text-off', mix(base, text, dark ? 0.32 : 0.305)),
    'accent-hover': accentHover,
    'on-accent': onAccent,
    'ink-hover': inkHover,
    'on-ink': onInk,
    focus: word('focus', accent, reading, QUIET),
    selection: own('selection', selectionDerived()),
    attention: word('attention', accent, reading, QUIET),
    warning: word('warning', meaning('warning'), [...reading, surfaces.code], BODY),
    error: word('error', meaning('error'), [...reading, surfaces.code], BODY),
    added: word('added', meaning('added'), [...reading, surfaces.code], BODY),
    removed: word('removed', meaning('removed'), [...reading, surfaces.code], BODY),
    'code-keyword': word(
      'code-keyword',
      fromLch({ l: lightness, c: coloured ? depth : 0.02, h: coloured ? hue.h : ink.h }),
      codeGrounds,
      BODY,
    ),
    ...codeWords,
    'code-function': word('code-function', text, codeGrounds, BODY),
    'code-property': word(
      'code-property',
      mix(text, codeWords['code-number'], 0.35),
      codeGrounds,
      BODY,
    ),
    'code-punctuation': word('code-punctuation', soft, codeGrounds, QUIET),
    'code-comment': word('code-comment', faint, codeGrounds, QUIET),
    terminal,
    'terminal-text': onTerminal('terminal-text', text),
    'terminal-cursor': onTerminal('terminal-cursor', accent),
    'terminal-selection': own('terminal-selection', alpha(overlay, dark ? 0.16 : 0.13)),
    'terminal-black': own('terminal-black', dark ? step(steps['terminal-black']) : text),
    'terminal-white': onTerminal('terminal-white', mix(base, text, dark ? 0.88 : 0.48)),
    'terminal-bright-black': onTerminal(
      'terminal-bright-black',
      mix(base, text, dark ? 0.52 : 0.62),
    ),
    'terminal-bright-white': onTerminal(
      'terminal-bright-white',
      dark ? strong : mix(base, text, 0.4),
    ),
    'terminal-red': onTerminal('terminal-red', meaning('terminal-red')),
    'terminal-green': onTerminal('terminal-green', meaning('terminal-green')),
    'terminal-yellow': onTerminal('terminal-yellow', meaning('terminal-yellow')),
    'terminal-blue': onTerminal('terminal-blue', meaning('terminal-blue')),
    'terminal-magenta': onTerminal('terminal-magenta', meaning('terminal-magenta')),
    'terminal-cyan': onTerminal('terminal-cyan', meaning('terminal-cyan')),
    'terminal-bright-red': onTerminal('terminal-bright-red', meaning('terminal-bright-red')),
    'terminal-bright-green': onTerminal('terminal-bright-green', meaning('terminal-bright-green')),
    'terminal-bright-yellow': onTerminal(
      'terminal-bright-yellow',
      meaning('terminal-bright-yellow'),
    ),
    'terminal-bright-blue': onTerminal('terminal-bright-blue', meaning('terminal-bright-blue')),
    'terminal-bright-magenta': onTerminal(
      'terminal-bright-magenta',
      meaning('terminal-bright-magenta'),
    ),
    'terminal-bright-cyan': onTerminal('terminal-bright-cyan', meaning('terminal-bright-cyan')),
    'mark-anthropic': word('mark-anthropic', meaning('mark-anthropic'), reading, QUIET),
    'mark-grok': word('mark-grok', meaning('mark-grok'), reading, QUIET),
  } satisfies Record<ColourName, Rgb>

  return { look, colours: written({ base, text, accent, ...out }), corrections }
}

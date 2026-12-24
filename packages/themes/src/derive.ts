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

/** Contrast every word reaches where it sits, what cannot be used now, and every control. */
export const BODY = 4.5
export const OFF = 3.5
export const QUIET = 3
/** Contrast of what lies behind a changed line against the code around it. */
export const SEEN = 1.24
/**
 * How strong the words that changed are marked inside a changed line, in percent of its colour. Code
 * is read on it: any stronger, High contrast and the app's own look would have to move their colours.
 */
export const WORD_TINT = 20
/** Contrast of the prompt bar's edge against the page: a picture may lie behind it. */
const EDGE = 1.5
/** Contrast of the chosen row against the sidebar, and of the person's own words against the page. */
const ROW = 1.09
const BUBBLE = 1.16
/** From this much colour on, a hue is one a person would name. */
const COLOURED = 0.03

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

/**
 * Code's hues beside the keyword, which is the accent's own: where each would like to be, best
 * first. Strings, numbers and types keep apart from the keyword and from each other.
 */
const CODE = {
  'code-string': [153, 75, 210, 20],
  'code-number': [260, 60, 320, 200],
  'code-type': [205, 320, 95, 265, 160, 20],
} as const
const APART = 44

/**
 * The bands of New chat start at the accent's hue and go on around the wheel by so much, from each
 * to the next, away from its yellow and green: a warm accent goes on through red to violet, a cool
 * one through blue. Each stands back a little more than the one before it.
 */
const BAND_TURN = 17
const BANDS = {
  dark: { least: 0.58, most: 0.76, down: 0.032 },
  light: { least: 0.5, most: 0.68, down: 0.012 },
} as const
const BAND_NAMES = ['band-1', 'band-2', 'band-3', 'band-4', 'band-5'] as const

const SOLID_SURFACES = [
  'sidebar',
  'card',
  'prompt',
  'tray',
  'menu',
  'menu-tray',
  'selected',
  'bubble',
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

/** The angle between two hues. */
const between = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180)

/** A surface with a breath of another colour in it, exactly as light as it was. */
const tinted = (surface: Rgb, by: Rgb, share: number): Rgb =>
  fromLch({ ...toLch(mix(surface, by, share)), l: toLch(surface).l })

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
  const wantedAccent = alpha(
    parseColour(seeds.accent) ?? parseColour(seeds.text) ?? parseColour(dark ? '#fff' : '#000')!,
    1,
  )
  const accented = toLch(wantedAccent)
  // The sidebar is the theme's largest quiet surface, so it says which theme this is: in the page's
  // own hue, or the accent's where the page has none.
  const sidebarStep = () => {
    const one = toLch(step(steps.sidebar))
    if (Math.max(page.c, accented.c) < COLOURED && page.c < 0.006) return fromLch(one)
    return fromLch({
      ...one,
      c: Math.max(one.c * 1.25, dark ? 0.014 : 0.012),
      h: page.c >= 0.006 ? page.h : accented.h,
    })
  }
  const own = <T extends ColourName>(name: T, derived: Rgb) => set[name] ?? derived
  /** The chosen row carries some of the accent, and is seen on the sidebar whatever that is. */
  const chosenRow = () => {
    const sidebar = over(set.sidebar ?? sidebarStep(), base)
    let row = tinted(step(steps.selected), wantedAccent, 0.16)
    for (let by = 0.01; by < 0.12 && contrast(row, sidebar) < ROW; by += 0.01)
      row = tinted(step(steps.selected + (dark ? by : -by)), wantedAccent, 0.16)
    return row
  }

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
    sidebar: solid('sidebar', sidebarStep()),
    card,
    prompt: solid('prompt', set.card ? card : step(steps.card + (dark ? 0.012 : 0))),
    tray: solid('tray', tinted(step(steps.tray), wantedAccent, dark ? 0.04 : 0.06)),
    menu: solid('menu', followsCard('menu') ? card : step(steps.menu)),
    'menu-tray': solid('menu-tray', step(steps['menu-tray'])),
    selected: solid('selected', chosenRow()),
    // Mixed below, once it is known what has to read on it.
    bubble: solid('bubble', base),
    code: solid('code', step(steps.code)),
    well: solid('well', step(steps.well)),
  }

  // ── text ──
  const derivedGrounds = [
    base,
    ...SOLID_SURFACES.filter((name) => !set[name] && !followsCard(name) && name !== 'bubble').map(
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
  // The person's own words lie on the accent, thinned until they read as well as anywhere.
  if (!set.bubble) {
    let share = accented.c < COLOURED ? 0.08 : dark ? 0.17 : 0.13
    const bubble = () => (surfaces.bubble = mix(base, wantedAccent, share))
    // A pale accent takes more of itself to be seen on the page.
    while (contrast(bubble(), base) < BUBBLE && share < 0.3) share += 0.01
    while (contrast(text, bubble()) < BODY * 1.2 && share > 0.01) share -= 0.01
  }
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
  const rows = [...reading, surfaces.selected]
  const faint = word('text-faint', mix(base, text, dark ? 0.47 : 0.48), rows, BODY)
  // A step above the quietest words, wherever those had to go.
  const softer = mix(base, text, dark ? 0.677 : 0.62)
  const least = toLch(faint).l + (dark ? 0.06 : -0.06)
  const soft = word(
    'text-soft',
    fromLch({ ...toLch(softer), l: (dark ? Math.max : Math.min)(toLch(softer).l, least) }),
    [...rows, surfaces.bubble],
    BODY,
  )
  const overlay = own(
    'overlay',
    fromLch({ l: dark ? 0.985 : 0.12, c: Math.min(ink.c, dark ? 0.02 : 0.03), h: ink.h }),
  )

  // ── what is pressed ──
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

  // ── what changed ──
  const hues = HUES[look]
  const meaning = (name: keyof (typeof HUES)['dark']): Rgb => {
    const [l, c, h] = hues[name]
    return fromLch({ l, c, h })
  }
  /**
   * Behind a changed line: seen at once against the code around it, and green or red on every
   * ground. Laid over a violet or a pink one a tint of green would be grey, so it has a hue and a
   * strength of its own and takes only its lightness from the ground.
   */
  const behindLine = (name: 'added' | 'removed'): Rgb => {
    const chosen = set[`${name}-fill`]
    if (chosen) return over(chosen, surfaces.code)
    const { h } = toLch(set[name] ?? meaning(name))
    const ground = toLch(surfaces.code).l
    const c = dark ? 0.052 : 0.05
    let fill = surfaces.code
    for (let by = 0.02; by <= 0.4; by += 0.004) {
      fill = fromLch({ l: dark ? ground + by : ground - by, c, h })
      if (contrast(fill, surfaces.code) >= SEEN) break
    }
    return fill
  }
  const changed = (name: 'added' | 'removed') => {
    const fill = behindLine(name)
    // The words that changed lie a step deeper in the same tint (panel.css).
    const deeper = over(alpha(set[name] ?? meaning(name), WORD_TINT / 100), fill)
    const mark = word(name, meaning(name), [...reading, surfaces.code, fill], BODY)
    return { fill, deeper, mark }
  }
  const added = changed('added')
  const removed = changed('removed')

  // ── code ──
  const codeGrounds = [
    base,
    surfaces.code,
    ...[added, removed].flatMap(({ fill, deeper }) => [fill, deeper]),
  ]
  const coloured = hue.c >= COLOURED
  const lightness = dark ? 0.79 : 0.48
  const depth = clamp(hue.c, 0.08, 0.13)
  const taken: number[] = coloured ? [hue.h] : []
  /** The first place on the wheel that is free, a little towards the accent; else the freest. */
  const place = (wanted: readonly number[]): number => {
    const room = (one: number) => Math.min(180, ...taken.map((other) => between(one, other)))
    const all = wanted.map((one) => (coloured ? towards(one, hue.h, 0.12) : one))
    const found =
      all.find((one) => room(one) >= APART) ?? all.toSorted((a, b) => room(b) - room(a))[0]!
    taken.push(found)
    return found
  }
  const codeWord = (name: ColourName, h: number, c = depth, l = lightness) =>
    word(name, fromLch({ l, c, h }), codeGrounds, BODY)
  const stringHue = place(CODE['code-string'])
  const numberHue = place(CODE['code-number'])
  // Types and functions share one more colour, the function's the quieter.
  const typeHue = place(CODE['code-type'])
  const number = codeWord('code-number', numberHue)

  // ── the terminal ──
  const wantedTerminal = solid('terminal', dark ? base : surfaces.card)
  // Its own words are moved to it, so any ground works as long as something can read there.
  const terminal = wantedTerminal
  const onTerminal = (name: ColourName, derived: Rgb) =>
    word(name, derived, [terminal], kindOf(name) === 'terminal' ? BODY : QUIET)

  // ── the bands ──
  const [near, ...further] = BAND_NAMES.map((name, i) => {
    const { least: low, most: high, down } = BANDS[look]
    const l = clamp(accented.l, low, high) - i * down
    // Without a colour to start from they are steps of the page's own grey.
    const c = coloured ? clamp(accented.c, 0.07, 0.2) * (1 - 0.09 * i) : Math.max(page.c, 0.012)
    const way = accented.h > 110 && accented.h < 290 ? 1 : -1
    const h = coloured
      ? (accented.h + way * BAND_TURN * i + 360) % 360
      : page.c > 0.004
        ? page.h
        : 265
    return alpha(own(name, fromLch({ l, c, h })), 1)
  }) as [Rgb, Rgb, Rgb, Rgb, Rgb]
  const shone = toLch(near)
  const bandLight = fromLch({
    l: dark ? 0.965 : 0.28,
    c: Math.min(shone.c, dark ? 0.03 : 0.07),
    h: shone.h,
  })

  const edge = own('edge', step(steps.edge))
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
    edge,
    'prompt-edge': own('prompt-edge', readable(alpha(edge, 1), [base], EDGE)),
    outline: own('outline', step(steps.outline)),
    frame: own('frame', { r: 0, g: 0, b: 0, a: 0 }),
    scrim: own(
      'scrim',
      dark ? { r: 0, g: 0, b: 0, a: 0.5 } : alpha(fromLch({ l: 0.18, c: 0.01, h: page.h }), 0.22),
    ),
    'text-strong': word('text-strong', strong, grounds, BODY),
    'text-soft': soft,
    'text-faint': faint,
    'text-off': word(
      'text-off',
      mix(base, text, dark ? 0.32 : 0.305),
      [base, surfaces.sidebar, surfaces.card, surfaces.menu, surfaces.code],
      OFF,
    ),
    'accent-hover': accentHover,
    'on-accent': onAccent,
    'ink-hover': inkHover,
    'on-ink': onInk,
    focus: word('focus', accent, reading, QUIET),
    selection: own('selection', selectionDerived()),
    attention: word('attention', accent, reading, QUIET),
    'band-1': near,
    'band-2': further[0]!,
    'band-3': further[1]!,
    'band-4': further[2]!,
    'band-5': further[3]!,
    'band-light': alpha(own('band-light', bandLight), 1),
    warning: word('warning', meaning('warning'), [...reading, surfaces.code], BODY),
    error: word('error', meaning('error'), [...reading, surfaces.code], BODY),
    added: added.mark,
    removed: removed.mark,
    'added-fill': added.fill,
    'removed-fill': removed.fill,
    'code-keyword': word(
      'code-keyword',
      fromLch({ l: lightness, c: coloured ? depth : 0.02, h: coloured ? hue.h : ink.h }),
      codeGrounds,
      BODY,
    ),
    'code-string': codeWord('code-string', stringHue),
    'code-number': number,
    'code-type': codeWord('code-type', typeHue),
    'code-function': codeWord(
      'code-function',
      typeHue,
      depth * 0.62,
      lightness + (dark ? 0.07 : -0.07),
    ),
    'code-property': word('code-property', mix(text, number, 0.35), codeGrounds, BODY),
    'code-attribute': codeWord('code-attribute', 293),
    'code-escape': codeWord('code-escape', 349),
    'code-punctuation': word('code-punctuation', soft, codeGrounds, QUIET),
    'code-comment': word('code-comment', faint, codeGrounds, BODY),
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

// Generates the dark theme layer for apps/ui from the designer's light CSS.
//
//   node apps/ui/scripts/dark-theme.mjs          writes apps/ui/public/theme-dark.css
//   node apps/ui/scripts/dark-theme.mjs --check  exits 1 when that file is out of date
//
// A PROPOSAL FOR LUNERI: the palette below is a starting point derived from his light palette by
// the rules written next to it, not a decision. His files are only read; nothing in them changes.
// Re-run after every import of his CSS (docs/luneri-ui-import.md) so new rules get their dark side.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ui = path.resolve(here, '..')
const styles = path.join(ui, 'src/styles')
export const OUT = path.join(ui, 'public/theme-dark.css')

/** His files and ours that colour the interface (tokens.css's lab set is not used by his
    components; dark.css sets the two of its values the page shows). */
export const SOURCES = [
  'new-design.css',
  'effort.css',
  'desktop.css',
  'panel.css',
  'chat.css',
  'swap-text.css',
  ...fs
    .readdirSync(path.join(styles, 'features'))
    .filter((name) => name.endsWith('.css'))
    .sort()
    .map((name) => `features/${name}`),
]

/* ---------- The palette rule ---------- */

/**
 * The anchor: the dark card (his white `--nd-main-bg`), as OKLab lightness, with his greys'
 * cool hue. Everything else follows from it by the rules below.
 */
export const CARD_L = 0.215
const HUE = 270
const NEUTRAL_C = 0.004

// sRGB <-> OKLab (Björn Ottosson's matrices).
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
function toOklab([r, g, b]) {
  const [R, G, B] = [r, g, b].map((v) => lin(v / 255))
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
function fromOklch(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180)
  const b = C * Math.sin((h * Math.PI) / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  return rgb.map((v) => Math.round(Math.min(1, Math.max(0, gam(v))) * 255))
}
const lch = (rgb) => {
  const [L, a, b] = toOklab(rgb)
  return { L, C: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 }
}
const luminance = ([r, g, b]) =>
  0.2126 * lin(r / 255) + 0.7152 * lin(g / 255) + 0.0722 * lin(b / 255)
const contrast = (x, y) => {
  const [a, b] = [luminance(x), luminance(y)].sort((p, q) => q - p)
  return (a + 0.05) / (b + 0.05)
}
const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`

/** The dark card itself. */
export const CARD = fromOklch(CARD_L, NEUTRAL_C, HUE)

/**
 * Rule 1, surfaces and edges (backgrounds, borders, rings): his light greys step DOWN from the
 * white card; in dark they step UP from the dark card by the same OKLab lightness. White itself
 * is the card. Hue and chroma: his own, near zero.
 */
export function surface(rgb) {
  const { L, C, h } = lch(rgb)
  return fromOklch(
    CARD_L + (1 - Math.min(1, L)),
    C < 0.01 ? NEUTRAL_C : Math.min(C, 0.02),
    C < 0.01 ? HUE : h,
  )
}

/** Rule 1b: the frame (his `--nd-rail-bg`) sits BELOW the card, by its light step. */
export function frame(rgb) {
  const { L } = lch(rgb)
  return fromOklch(CARD_L - (1 - L), NEUTRAL_C, HUE)
}

/**
 * Rule 2, ink (text, icons, ink fills, meaning colours): the same contrast against the dark
 * card as it has against white, at its own hue and chroma. So primary text stays primary,
 * muted stays muted, amber stays as readable as it was.
 */
export function ink(rgb) {
  const want = contrast(rgb, [255, 255, 255])
  const { C, h } = lch(rgb)
  const hue = C < 0.01 ? HUE : h
  const chroma = C < 0.01 ? NEUTRAL_C : C
  let lo = CARD_L
  let hi = 1
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (contrast(fromOklch(mid, chroma, hue), CARD) < want) lo = mid
    else hi = mid
  }
  return fromOklch(hi, chroma, hue)
}

/** Rule 3, overlays: a black veil (hover, fill, hairline) becomes a white veil of the same
    strength; a white veil becomes a veil of the dark card. */
const veil = (a) => `rgb(255 255 255 / ${pct(a)})`
const cardVeil = (a) => `rgb(${CARD.join(' ')} / ${pct(a)})`
/** Rule 4, shadows stay black but need more to show on dark: 2.5x, at most 60%. */
const shade = (a) => `rgb(0 0 0 / ${pct(Math.min(0.6, a * 2.5))})`
const pct = (a) => `${Math.round(a * 1000) / 10}%`

/* ---------- Roles his tokens have (the rule cannot see a name) ---------- */

/** Tokens whose role differs from what their value and property suggest. */
export const ROLES = {
  '--nd-rail-bg': 'frame',
  '--nd-line-highlight': 'none',
  '--nd-line-highlight-soft': 'none',
  '--nd-bar': 'ink',
  '--nd-accent': 'ink',
  '--nd-active-text': 'ink',
  '--nd-top-name': 'ink',
  '--nd-top-chevron': 'ink',
  '--nd-effort-level': 'ink',
  '--nd-effort-version': 'ink',
  '--yl-chat-hint': 'ink',
}

/* ---------- Values ---------- */

const COLOR =
  /#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[\d.]+[\s,]+[\d.]+[\s,]+[\d.]+(?:\s*[,/]\s*[\d.]+%?)?\s*\)|\b(?:white|black)\b/g

function parse(text) {
  const t = text.toLowerCase()
  if (t === 'white') return [255, 255, 255, 1]
  if (t === 'black') return [0, 0, 0, 1]
  if (t.startsWith('#')) {
    let h = t.slice(1)
    if (h.length <= 4) h = [...h].map((c) => c + c).join('')
    const n = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
    return [...n, h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1]
  }
  const [r, g, b, a] = t
    .replace(/rgba?\(|\)/g, '')
    .split(/[\s,/]+/)
    .filter(Boolean)
  return [
    Number(r),
    Number(g),
    Number(b),
    a === undefined ? 1 : a.endsWith('%') ? Number(a.slice(0, -1)) / 100 : Number(a),
  ]
}

/** What one colour becomes, in a declaration of the given kind ('fg', 'bg', 'edge',
    'shadow', 'ring', 'frame', 'ink', 'none'). Undefined: it stays. */
export function darkColour(text, kind) {
  const [r, g, b, a] = parse(text)
  const rgb = [r, g, b]
  const { L, C } = lch(rgb)
  if (kind === 'none') return 'transparent'
  if (a < 1) {
    if (kind === 'shadow') return shade(a)
    // Near-black veils (black, ink, his rgb(17 17 17), the scrim's rgb(18 18 22)).
    if (L < 0.3) return kind === 'fg' || kind === 'ink' ? veil(a) : veil(a)
    if (L > 0.97) return cardVeil(a)
    return undefined
  }
  if (kind === 'shadow') {
    // An opaque colour in a shadow is a drawn edge (a ring), except black.
    if (L < 0.01) return undefined
    return hex(C < 0.02 ? surface(rgb) : ink(rgb))
  }
  if (kind === 'frame') return hex(frame(rgb))
  const neutral = C < 0.02
  if (kind === 'ink' || kind === 'fg') {
    // White text sits on ink; in dark the ink is light and the text the card.
    if (neutral && L > 0.97) return hex(CARD)
    return hex(ink(rgb))
  }
  // Backgrounds and edges.
  if (L < 0.01) return undefined // pure black: device art (the phone), masks
  if (!neutral) return L < 0.75 ? undefined : hex(surface(rgb)) // meaning fills stay
  if (L < 0.5) return hex(ink(rgb)) // an ink fill (buttons, the send button)
  return hex(surface(rgb))
}

/** A declaration's kind, from its property (and, for a token, its name and value). */
export function kindOf(prop, value) {
  if (prop.startsWith('--')) {
    if (ROLES[prop]) return ROLES[prop]
    if (/shadow/.test(prop) || /\d+px\s+\d/.test(value)) return 'shadow'
    if (/(^|-)(text|ink|fg|tick|hint)(-|$)/.test(prop.slice(2))) return 'fg'
    if (/edge|line|border|ring/.test(prop)) return 'edge'
    return 'bg'
  }
  if (/shadow/.test(prop)) return 'shadow'
  if (/^(color|fill|stroke|caret-color|-webkit-text-fill-color|text-decoration-color)$/.test(prop))
    return 'fg'
  if (/^(border|outline|column-rule)/.test(prop)) return 'edge'
  if (prop === 'scrollbar-color') return 'bg'
  if (/^(background|--)/.test(prop) || prop === 'accent-color') return 'bg'
  return undefined
}

/** Maps every colour in a value; shadow lists part by part (a 0 0 0 Npx part is a ring). */
export function darkValue(prop, value) {
  const kind = kindOf(prop, value)
  if (!kind) return undefined
  const parts = kind === 'shadow' ? splitTop(value) : [value]
  let changed = false
  const out = parts.map((part) => {
    const ring =
      kind === 'shadow' && /^\s*(inset\s+)?0(px)?\s+0(px)?\s+0(px)?\s+[\d.]+px/.test(part)
    const partKind = ring ? 'edge' : kind
    return part.replace(COLOR, (match) => {
      const next = darkColour(match, partKind)
      if (next === undefined || next === match) return match
      changed = true
      return next
    })
  })
  return changed ? out.join(',') : undefined
}

function splitTop(value) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++
    else if (value[i] === ')') depth--
    else if (value[i] === ',' && depth === 0) {
      parts.push(value.slice(start, i))
      start = i + 1
    }
  }
  parts.push(value.slice(start))
  return parts
}

/* ---------- Selectors ---------- */

const LIGHT_ATTR = /\[data-theme=['"]light['"]\]/g
const DARK_ATTR = "[data-theme='dark']"
const ROOT_LED = /^(:root|html)((?:\[[^\]]*\]|:not\([^)]*\)|:where\([^)]*\)|:root)*)(.*)$/s

/**
 * His selector, scoped to dark. Two strengths:
 *
 * - `step` (ordinary declarations): his specificity plus exactly one type selector (`html`;
 *   the theme test sits in `:where()`, which weighs nothing). Every rule of his that sets a
 *   colour is copied with the same step, so the copies rank among themselves as his rules do,
 *   and each copy outranks every rule of his it competed with, whatever order the stylesheets
 *   load in. A `[data-theme='light']` in his selector becomes `[data-theme='dark']`.
 * - `strong` (custom properties): his specificity plus `html:root[data-theme='dark']`, so his
 *   tokens' dark values beat the lab's old dark blocks (`:root[data-theme='dark'] .nd`). A
 *   light-scoped token rule keeps its extra weight as a dark one.
 *
 * Undefined: a selector already scoped to dark (his lab's old dark values): left alone.
 */
export function darkSelector(selector, strength = 'step') {
  const out = []
  for (const one of splitTop(selector)) {
    const s = one.trim()
    if (s.includes("[data-theme='dark']") || s.includes('[data-theme="dark"]')) continue
    const sel = s.replace(LIGHT_ATTR, DARK_ATTR)
    const m = ROOT_LED.exec(sel)
    if (strength === 'strong') {
      if (m) out.push(`html:root${DARK_ATTR}${m[2]}${m[3]}`)
      else out.push(`html:root${DARK_ATTR} ${sel}`)
    } else if (m && m[1] === 'html') out.push(`html:is(html):where(${DARK_ATTR})${m[2]}${m[3]}`)
    else if (m) out.push(`html:root:where(${DARK_ATTR})${m[2]}${m[3]}`)
    else out.push(`html:where(${DARK_ATTR}) ${sel}`)
  }
  return out.length ? out.join(',\n') : undefined
}

/* ---------- A small CSS reader (his CSS has no nesting; at-rules hold rules) ---------- */

/** Reads CSS into rules: { selector, decls: [{ prop, value, important }], line, at } where
    `at` is the chain of enclosing at-rules, outermost first ({ name, params }). */
export function readCss(css) {
  const rules = []
  // Comments out, keeping line numbers.
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  let i = 0
  const lineAt = (at) => text.slice(0, at).split('\n').length
  function block(at) {
    while (i < text.length) {
      const open = text.indexOf('{', i)
      const close = text.indexOf('}', i)
      const semi = text.indexOf(';', i)
      if (close !== -1 && (open === -1 || close < open)) {
        i = close + 1
        return
      }
      if (open === -1) return
      // A statement at-rule (@import ...;) before the next block.
      if (semi !== -1 && semi < open && /^\s*@/.test(text.slice(i, semi))) {
        i = semi + 1
        continue
      }
      const head = text.slice(i, open).trim()
      const start = open
      i = open + 1
      if (head.startsWith('@')) {
        const m = /^@([\w-]+)\s*([\s\S]*)$/.exec(head)
        const name = m[1]
        if (
          /^(media|supports|container|starting-style|layer)$/.test(name) ||
          name.endsWith('keyframes')
        ) {
          block([...at, { name, params: m[2].trim().replace(/\s+/g, ' ') }])
        } else {
          // @property, @font-face: no rules inside.
          i = text.indexOf('}', i) + 1
        }
        continue
      }
      const end = text.indexOf('}', i)
      const body = text.slice(i, end)
      i = end + 1
      const decls = []
      for (const part of splitDecls(body)) {
        const colon = part.indexOf(':')
        if (colon < 0) continue
        const prop = part.slice(0, colon).trim()
        let value = part.slice(colon + 1).trim()
        const important = /!important\s*$/.test(value)
        if (important) value = value.replace(/\s*!important\s*$/, '')
        if (prop) decls.push({ prop, value: value.replace(/\s+/g, ' '), important })
      }
      rules.push({ selector: head.replace(/\s+/g, ' '), decls, line: lineAt(start), at })
    }
  }
  block([])
  return rules
}

function splitDecls(body) {
  const out = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let k = 0; k < body.length; k++) {
    const c = body[k]
    if (quote) {
      if (c === quote && body[k - 1] !== '\\') quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === ';' && depth === 0) {
      out.push(body.slice(start, k))
      start = k + 1
    }
  }
  out.push(body.slice(start))
  return out.map((p) => p.trim()).filter(Boolean)
}

/* ---------- The file ---------- */

const hasColour = (value) => {
  COLOR.lastIndex = 0
  const yes = COLOR.test(value)
  COLOR.lastIndex = 0
  return yes
}

/** The rule, as the layer's header. */
const HEADER = `/*
 * Dark theme: A PROPOSAL FOR LUNERI. A starting point for him to replace, not a decision.
 * GENERATED by apps/ui/scripts/dark-theme.mjs from the light CSS: do not edit by hand.
 *
 * Nothing in his CSS changes. This file is loaded only while the window is dark (theme-boot.js
 * and src/features/theme/theme.ts add it), and every rule in it is scoped to
 * [data-theme='dark']. Light carries none of it.
 *
 * How the dark values come from his light palette (applied by the script to every colour in his
 * rules and tokens, so nothing is picked per element):
 *
 *   Anchor  The card (his white: dashboard, panels, sheets) becomes @CARD@, OKLab lightness
 *           @CARD_L@, at his greys' cool hue with near-zero chroma.
 *   1  Surfaces and edges (backgrounds, borders, rings) step DOWN from white in light; in dark
 *      they step UP from the card by the same OKLab lightness. Same order, same distances.
 *   1b The frame (his --nd-rail-bg, the grey window around the cards) is the one surface BELOW
 *      the card, by the same step: @FRAME@.
 *   2  Ink (text, icons, ink buttons, amber/red/green meaning colours) keeps its contrast ratio:
 *      the same against the dark card as against white, at its own hue (#1f1f22 -> @TEXT@,
 *      #6b6b70 -> @TEXT2@, #8a8a90 -> @TEXT3@). Ink buttons turn light and the white text on
 *      them takes the card colour.
 *   3  A black veil (hovers, fills, hairlines) becomes a white veil of the same strength; a
 *      white veil becomes a veil of the card.
 *   4  Shadows stay black at 2.5 times the strength (at most 60%); a "0 0 0 Npx" ring in a
 *      shadow list is an edge (rule 1 or 3).
 *   Kept  Pure black (the phone mock-up), saturated fills (the amber bar, the red close
 *      button), masks, and colours set by his own old dark rules.
 *
 * Every rule of his that sets a colour is copied, one type selector stronger (a rule that sets
 * it from a variable unchanged), so his rules keep their rank among themselves in dark too.
 * Tokens (custom properties) are made stronger than his lab's old dark blocks.
 */`

export function generate() {
  const blocks = []
  const untouched = []
  for (const file of SOURCES) {
    const css = fs.readFileSync(path.join(styles, file), 'utf8')
    const rules = []
    const wrap = (rule, selector, decls) => {
      let text = [`${selector} {`, ...decls, '}'].join('\n')
      for (const a of [...rule.at].reverse()) {
        const inner = text.replace(/^/gm, '  ')
        text = [`@${a.name}${a.params ? ` ${a.params}` : ''} {`, inner, '}'].join('\n')
      }
      return [`/* ${file}:${rule.line} */`, text].join('\n')
    }
    for (const rule of readCss(css)) {
      const frames = rule.at.find((a) => a.name.endsWith('keyframes'))
      if (frames) {
        if (rule.decls.some((d) => hasColour(d.value))) {
          const note = `${file} @keyframes ${frames.params}`
          if (!untouched.includes(note)) untouched.push(note)
        }
        continue
      }
      const tokens = []
      const decls = []
      for (const d of rule.decls) {
        if (/^(-webkit-)?mask/.test(d.prop)) continue
        const end = d.important ? ' !important' : ''
        if (d.prop.startsWith('--')) {
          if (!hasColour(d.value)) continue
          const next = darkValue(d.prop, d.value)
          if (next !== undefined) tokens.push(`  ${d.prop}: ${next}${end};`)
          continue
        }
        if (!kindOf(d.prop, d.value)) continue
        const next = hasColour(d.value) ? darkValue(d.prop, d.value) : undefined
        decls.push(`  ${d.prop}: ${next ?? d.value}${end};`)
      }
      if (tokens.length) {
        const selector = darkSelector(rule.selector, 'strong')
        if (selector) rules.push(wrap(rule, selector, tokens))
      }
      if (decls.length) {
        const selector = darkSelector(rule.selector)
        if (selector) rules.push(wrap(rule, selector, decls))
      }
    }
    if (rules.length)
      blocks.push([`/* ---------- ${file} ---------- */`, '', rules.join('\n\n')].join('\n'))
  }
  const head = HEADER.replace('@CARD@', hex(CARD))
    .replace('@CARD_L@', String(CARD_L))
    .replace('@FRAME@', hex(frame([243, 244, 246])))
    .replace('@TEXT@', hex(ink([31, 31, 34])))
    .replace('@TEXT2@', hex(ink([107, 107, 112])))
    .replace('@TEXT3@', hex(ink([138, 138, 144])))
  const notReached = untouched.map((u) => ` *   ${u}`).join('\n') || ' *   none'
  const base = [
    "/* Not reached (an animation's colours cannot be scoped to a theme from outside):",
    notReached,
    ' */',
    '',
    "/* The page behind the frame (tokens.css's lab values; his components draw over it). */",
    "html:root[data-theme='dark'] {",
    `  --bg: ${hex(frame([243, 244, 246]))};`,
    `  --text: ${hex(ink([31, 31, 34]))};`,
    '}',
  ].join('\n')
  return [head, '', base, '', blocks.join('\n\n'), ''].join('\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = generate()
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : ''
    if (now !== text) {
      console.error(
        `${path.relative(process.cwd(), OUT)} is out of date: run node apps/ui/scripts/dark-theme.mjs`,
      )
      process.exit(1)
    }
  } else {
    fs.mkdirSync(path.dirname(OUT), { recursive: true })
    fs.writeFileSync(OUT, text)
    console.log(`wrote ${path.relative(process.cwd(), OUT)}`)
  }
}

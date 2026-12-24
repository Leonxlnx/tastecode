/**
 * Draws a ```mermaid block's source into an SVG element (Mermaid.tsx shows it). Mermaid is
 * big, so it's loaded the first time a finished block asks for it, never with the app and
 * never while a reply streams; one drawing runs at a time (Mermaid keeps global state), and
 * what was drawn is kept, so a chat opened again shows its diagrams at once.
 *
 * Nothing in a diagram's text may run or reach out: Mermaid runs with securityLevel strict
 * (labels as plain SVG text, no links, no click handlers) and the diagram can't change that
 * or the look from inside (`secure` below); what it hands back is cleaned once more here
 * (`clean`) before it is put into the page as elements, never as HTML. A diagram that names
 * something to load isn't drawn at all (`loadsSomething`).
 */
import type { MermaidConfig } from 'mermaid'

export type Look = 'light' | 'dark'

/** The app's inks, as plain colours Mermaid can compute with. */
export type Inks = {
  text: string
  text2: string
  text3: string
  line: string
  paper: string
  ground: string
  warn: string
  font: string
  /** Mixes of the text over the ground, strongest first: pie slices and the like. */
  shades: string[]
}

const parts = (colour: string) => (colour.match(/[\d.]+/g) ?? []).map(Number)

/** The text over the ground at `share`, as one opaque colour. */
function mix(text: string, ground: string, share: number) {
  const [tr = 0, tg = 0, tb = 0] = parts(text)
  const [gr = 0, gg = 0, gb = 0] = parts(ground)
  const at = (t: number, g: number) => Math.round(g + (t - g) * share)
  return `rgb(${at(tr, gr)}, ${at(tg, gg)}, ${at(tb, gb)})`
}

/** How light a colour looks (CIE L*, 0 to 100). */
export function lightness(colour: string): number {
  const [r = 0, g = 0, b = 0] = parts(colour).map((c) => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return y <= 216 / 24389 ? (y * 24389) / 27 : 116 * Math.cbrt(y) - 16
}

/** Where each shade sits between the ground (0) and the text (1), by how light it looks. */
const STEPS = [0.5, 0.42, 0.34, 0.26, 0.18, 0.1]

/**
 * Pie slices and the like: greys between the ground and the text, spaced evenly by how light
 * they look. Mixed by share instead, the dark end crowded (in dark, four of six slices sat
 * within 10 L* of each other). The strongest stays far enough from the text that it reads on it.
 */
export function shadesOf(text: string, ground: string): string[] {
  const low = lightness(ground)
  const high = lightness(text)
  return STEPS.map((step) => {
    const want = low + (high - low) * step
    let [a, b] = [0, 1]
    for (let i = 0; i < 24; i++) {
      const m = (a + b) / 2
      if ((lightness(mix(text, ground, m)) - want) * Math.sign(high - low) < 0) a = m
      else b = m
    }
    return mix(text, ground, (a + b) / 2)
  })
}

type Engine = (typeof import('mermaid'))['default']

let engine: Promise<Engine> | null = null
const load = () => (engine ??= import('mermaid').then((module) => module.default))

let turn: Promise<unknown> = Promise.resolve()
let made = 0

const KEPT = 60
const kept = new Map<string, SVGSVGElement | 'failed'>()

/** What a drawing is made in: the look, and the theme it is drawn with when one is chosen. */
export type Paint = Look | `${Look} ${string}`

const keyOf = (paint: Paint, source: string) => `${paint}\n${source}`

/** What was drawn for this source and look before, if anything (a copy to put in a page). */
export function keptDiagram(paint: Paint, source: string): SVGSVGElement | 'failed' | undefined {
  const found = kept.get(keyOf(paint, source))
  return found === undefined || found === 'failed'
    ? found
    : (found.cloneNode(true) as SVGSVGElement)
}

function put<T>(into: Map<string, T>, key: string, value: T) {
  into.delete(key)
  into.set(key, value)
  while (into.size > KEPT) into.delete(into.keys().next().value!)
}

const keep = (key: string, value: SVGSVGElement | 'failed') => put(kept, key, value)

/**
 * The width a source was first drawn for. Drawn again in the other look it is drawn for the same
 * one, whatever the column has become: a gantt chart fills its width, came out another height in
 * a window made narrower since, and moved the text under it.
 */
const widths = new Map<string, number>()

/** The least a chart that fills its width is drawn for: narrower, its days lie on each other. */
const NARROWEST = 320

/** The full column without the card's padding: drawn for while the column has no width itself. */
const FULL = 688

/** Keys a diagram's own `%%{init}%%` or front matter may not set: how safe it is and how it looks. */
const SECURE = [
  'secure',
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'suppressErrorRendering',
  'maxEdges',
  'theme',
  'themeVariables',
  'themeCSS',
  'darkMode',
  'fontFamily',
  'altFontFamily',
  'htmlLabels',
  'dompurifyConfig',
  'look',
  'handDrawnSeed',
  'layout',
  'elk',
  'deterministicIds',
  'deterministicIDSeed',
  'legacyMathML',
  'forceLegacyMathML',
]

export function configFor(look: Look, inks: Inks, width: number): MermaidConfig {
  const { text, text2, text3, line, paper, ground, warn, font, shades } = inks
  const pie = Object.fromEntries(shades.map((shade, i) => [`pie${i + 1}`, shade]))
  const scale = Object.fromEntries(
    shades.flatMap((shade, i) => [
      [`cScale${i}`, shade],
      [`cScaleLabel${i}`, text],
    ]),
  )
  const off = { useMaxWidth: false }
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    secure: SECURE,
    htmlLabels: false,
    theme: 'base',
    darkMode: look === 'dark',
    fontFamily: font,
    fontSize: 13,
    themeVariables: {
      darkMode: look === 'dark',
      fontFamily: font,
      fontSize: '13px',
      background: ground,
      primaryColor: paper,
      primaryTextColor: text,
      primaryBorderColor: text3,
      secondaryColor: ground,
      secondaryTextColor: text,
      secondaryBorderColor: text3,
      tertiaryColor: ground,
      tertiaryTextColor: text,
      tertiaryBorderColor: line,
      mainBkg: paper,
      nodeBorder: text3,
      nodeTextColor: text,
      textColor: text,
      titleColor: text,
      lineColor: text2,
      clusterBkg: ground,
      clusterBorder: line,
      edgeLabelBackground: ground,
      noteBkgColor: ground,
      noteTextColor: text,
      noteBorderColor: text3,
      actorBkg: paper,
      actorBorder: text3,
      actorTextColor: text,
      actorLineColor: text3,
      signalColor: text2,
      signalTextColor: text,
      labelBoxBkgColor: paper,
      labelBoxBorderColor: text3,
      labelTextColor: text,
      loopTextColor: text,
      activationBkgColor: ground,
      activationBorderColor: text3,
      sequenceNumberColor: paper,
      classText: text,
      attributeBackgroundColorOdd: paper,
      attributeBackgroundColorEven: ground,
      transitionColor: text2,
      transitionLabelColor: text2,
      stateLabelColor: text,
      stateBkg: paper,
      labelBackgroundColor: ground,
      compositeBackground: ground,
      compositeTitleBackground: paper,
      altBackground: ground,
      innerEndBackground: text3,
      specialStateColor: text2,
      ...pie,
      // A gap of the card's own ground between slices: neighbours tell apart without colour.
      pieStrokeColor: ground,
      pieStrokeWidth: '2px',
      pieOuterStrokeColor: line,
      pieOuterStrokeWidth: '1px',
      pieTitleTextColor: text,
      pieSectionTextColor: text,
      pieTitleTextSize: '15px',
      pieSectionTextSize: '12px',
      pieLegendTextSize: '13px',
      pieLegendTextColor: text,
      pieOpacity: '1',
      ...scale,
      sectionBkgColor: ground,
      altSectionBkgColor: paper,
      sectionBkgColor2: ground,
      taskBkgColor: shades[2] ?? text3,
      taskBorderColor: text3,
      taskTextColor: text,
      taskTextLightColor: text,
      taskTextOutsideColor: text,
      taskTextDarkColor: text,
      activeTaskBkgColor: shades[3] ?? ground,
      activeTaskBorderColor: text2,
      doneTaskBkgColor: shades[4] ?? ground,
      doneTaskBorderColor: text3,
      critBkgColor: warn,
      critBorderColor: warn,
      todayLineColor: text2,
      gridColor: line,
      excludeBkgColor: ground,
      relationColor: text2,
      relationLabelColor: text,
      relationLabelBackground: ground,
      git0: shades[0],
      // Also the mindmap centre's text (on git0): the text ink reads on every shade, the paper
      // did not (dark grey on grey in dark).
      gitBranchLabel0: text,
    },
    flowchart: { ...off, htmlLabels: false, curve: 'basis', padding: 12 },
    sequence: {
      ...off,
      mirrorActors: false,
      width: 120,
      height: 36,
      actorMargin: 48,
      boxMargin: 8,
      messageMargin: 32,
      actorFontSize: 13,
      messageFontSize: 13,
      noteFontSize: 12,
    },
    class: { ...off, htmlLabels: false },
    state: { ...off },
    er: { ...off },
    gantt: {
      ...off,
      useWidth: Math.max(NARROWEST, Math.round(width)),
      axisFormat: '%b %-d',
      tickInterval: '1day',
      fontSize: 12,
      sectionFontSize: 12,
      barHeight: 22,
      barGap: 6,
      topPadding: 40,
    },
    pie: { ...off },
    mindmap: { ...off },
    journey: { ...off },
    timeline: { ...off },
    gitGraph: { ...off },
    quadrantChart: { ...off },
    requirement: { ...off },
    sankey: { ...off },
    xyChart: { ...off },
    block: { ...off },
    architecture: { ...off },
  }
}

/** Elements that can run something, load something, link somewhere or show HTML. */
const DROP = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'image',
  'audio',
  'video',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'discard',
  'handler',
  'listener',
])

/** `url(...)` that points anywhere but into the drawing itself. */
const OUTSIDE = /url\(\s*(?!['"]?#)[^)]*\)/gi

const cleanCss = (css: string) => css.replace(/@import[^;]*;?/gi, '').replace(OUTSIDE, 'none')

/**
 * The SVG element of some markup. As XML first; Mermaid's links can come back with an
 * `xlink:` prefix it never declares, which XML refuses, so then as HTML, whose parser
 * reads SVG leniently (a parsed document runs nothing).
 */
function readSvg(markup: string): Element | null {
  const xml = new DOMParser().parseFromString(markup, 'image/svg+xml')
  if (
    xml.documentElement.nodeName.toLowerCase() === 'svg' &&
    !xml.getElementsByTagName('parsererror').length
  )
    return xml.documentElement
  if (!/^\s*<svg[\s>]/i.test(markup)) return null
  const html = new DOMParser().parseFromString(markup, 'text/html')
  return html.body.firstElementChild?.localName === 'svg' ? html.body.firstElementChild : null
}

/**
 * Mermaid drops a bare `>` from a flowchart label (and, with labels drawn as SVG text, leaves
 * its own `#quot;` as the literal "&quot;"), while its entity forms survive. So inside a
 * flowchart's node shapes and edge labels `<` and `>` are handed over as `#lt;` / `#gt;`, and
 * `decodeText` below turns entities left in the drawing's text back into characters. Text stays
 * text: nothing here can make markup.
 */
export function protectLabels(source: string): string {
  const first = source.split('\n').find((line) => line.trim() && !line.trim().startsWith('%%'))
  if (!first || !/^\s*(flowchart|graph)\b/i.test(first)) return source
  const swap = (inner: string) => inner.replaceAll('<', '#lt;').replaceAll('>', '#gt;')
  return source
    .split('\n')
    .map((line) =>
      line.trim().startsWith('%%')
        ? line
        : line
            .replace(/"([^"\n]*)"/g, (_, inner: string) => `"${swap(inner)}"`)
            .replace(/\|([^|\n]*)\|/g, (_, inner: string) => `|${swap(inner)}|`)
            .replace(/\[([^[\]"\n]*)\]/g, (_, inner: string) => `[${swap(inner)}]`)
            .replace(/\{([^{}"\n]*)\}/g, (_, inner: string) => `{${swap(inner)}}`),
    )
    .join('\n')
}

/**
 * A diagram's text as Mermaid reads it (preprocessDiagram, its own patterns as of 11.17.2): the
 * settings in front, every `%%{…}%%` and then the lines of comment taken out, in that order.
 */
const asMermaidReads = (source: string) =>
  source
    .replace(/\r\n?/g, '\n')
    .replace(/^([^\S\n\r]*)-{3}\s*[\n\r](.*?)[\n\r]\1-{3}\s*[\n\r]+/s, '')
    .replace(
      /%{2}\{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!\}%{2}).|\r?\n)*))?\s*(?:\}%{2})?/gi,
      '',
    )
    .replace(/^[^\S\n]*%%(?!\{)[^\n]+\n?/gm, '')

/** A style's text with its escapes read (`u\72l(` is `url(`). */
const unescaped = (css: string) =>
  css.replace(/\\(?:([\da-f]{1,6})\s?|(.))/gi, (_, code: string | undefined, char: string) => {
    const point = code === undefined ? 0 : parseInt(code, 16)
    return code === undefined ? char : point <= 0x10ffff ? String.fromCodePoint(point) : ''
  })

function loadedByCss(css: string): boolean {
  if (/@import\b/i.test(css)) return true
  for (const [, address] of css.matchAll(/\b(?:url|image-set)\(([^)]*)/gi))
    if (/[:/\\]/.test(address!)) return true
  return false
}

/** Whether a line has `mark` behind words that match: once through each line, however long. */
const inLine = (text: string, words: RegExp, mark: string) =>
  text.split('\n').some((line) => {
    const at = line.search(words)
    return at >= 0 && line.includes(mark, at)
  })

/**
 * Whether a diagram asks for something to be loaded: a picture in a node (`A@{ img: "…" }`),
 * an icon on a participant (`properties A: {"icon": "…"}`), a `url(…)` or `@import` in a style.
 * Mermaid loads these while it draws, in the page and before `clean` sees the drawing, and the
 * packaged page's policy lets a `file://host/…` picture through, which contacts that host.
 * Such a diagram stays its source. A name can be written around (escapes in the node's YAML or
 * in a style, a directive Mermaid takes out of the middle of a word), so those count as well.
 * Looked for in the text as written and as Mermaid reads it, with any white space in a line
 * taken for a space, as its grammars do.
 */
export function loadsSomething(source: string): boolean {
  if (/\S[ \t]*%%\{/.test(source) && /@\{|\b(?:properties|classDef|style)\b/i.test(source))
    return true
  return [source, asMermaidReads(source)].some((text) =>
    loadsIn(text.replace(/\r\n?/g, '\n').replace(/[^\S\n]/g, ' ')),
  )
}

function loadsIn(text: string): boolean {
  if (loadedByCss(text) || loadedByCss(unescaped(text))) return true
  if (inLine(text, /\b(?:classDef|style|linkStyle|Update\w*Style)\b/i, '\\')) return true
  if (text.includes('@{') && (/\bimg\b/i.test(text) || /\\(?:[xu]|\n)/i.test(text))) return true
  // A statement needs no line of its own behind what closes one (`end`, an `accDescr {…}`).
  return inLine(text, /(?:^|[;}]|\bend\b|\bsequenceDiagram\b) *properties\b/i, '{')
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** Entities left as literal text in the drawing's labels, back to the characters they name. */
function decodeText(root: Element) {
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // Labels only: style text was cleaned as CSS before this, and must not gain characters after.
    if (node.parentElement?.localName.toLowerCase() === 'style') continue
    const text = node.nodeValue ?? ''
    if (!text.includes('&')) continue
    node.nodeValue = text.replace(
      /&(amp|lt|gt|quot|apos|#\d{1,6}|#x[\da-f]{1,6});/gi,
      (whole, name: string) => {
        if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole
        const code =
          name[1] === 'x' || name[1] === 'X'
            ? parseInt(name.slice(2), 16)
            : parseInt(name.slice(1), 10)
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
      },
    )
  }
}

/**
 * A label inside a circle (the mindmap's centre, `((…))`) comes back from Mermaid placed at the
 * circle's middle but drawn from its first letter, so it ran out of the circle on the right
 * ("Synta"). Such a label is centred on that middle instead; the circle was already sized for it.
 */
function centreCircleLabels(root: Element) {
  for (const node of Array.from(root.querySelectorAll('g.node'))) {
    const shape = Array.from(node.children).find((child) => child.localName !== 'g')
    const label = Array.from(node.children).find(
      (child) => child.localName === 'g' && child.classList.contains('label'),
    )
    if (shape?.localName !== 'circle' || !label) continue
    if (!/^\s*translate\(\s*0\s*[, ]/.test(label.getAttribute('transform') ?? '')) continue
    for (const text of Array.from(label.querySelectorAll('text')))
      text.setAttribute('text-anchor', 'middle')
  }
}

/**
 * Takes out of an SVG whatever could run, load or link: scripts, embedded HTML, pictures,
 * animations (they can rewrite a link), every `on…` handler, every reference that leaves the
 * drawing, and links (their text stays). Returns the cleaned root, or null if it isn't an SVG.
 */
export function clean(markup: string): SVGSVGElement | null {
  const root = readSvg(markup)
  if (!root) return null
  const walk = (el: Element) => {
    // Copies: both change while they're walked.
    for (const child of Array.from(el.children)) {
      const name = child.localName.toLowerCase()
      if (DROP.has(name)) {
        child.remove()
        continue
      }
      walk(child)
      if (name === 'a') child.replaceWith(...child.childNodes)
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      const value = attr.value
      if (name.startsWith('on')) el.removeAttributeNode(attr)
      else if ((name === 'href' || name.endsWith(':href')) && !value.trim().startsWith('#'))
        el.removeAttributeNode(attr)
      else if (name === 'style') el.setAttribute(attr.name, cleanCss(value))
      else if (/url\(/i.test(value) && OUTSIDE.test(value)) el.removeAttributeNode(attr)
      OUTSIDE.lastIndex = 0
    }
    if (el.localName.toLowerCase() === 'style') el.textContent = cleanCss(el.textContent ?? '')
  }
  walk(root)
  decodeText(root)
  centreCircleLabels(root)
  return root as unknown as SVGSVGElement
}

/**
 * Waits for the parts of the app's font a diagram's letters are in. The font comes in parts, each
 * loaded when a letter of it is first shown (Cyrillic, Greek, Polish); a label measured before
 * that is measured in the font standing in for it, and is wider in its shape than it was given.
 */
const lettersLoaded = (font: string, source: string) =>
  document.fonts?.load(`13px ${font}`, source).then(
    () => {},
    () => {},
  )

/**
 * Draws a source in the given look and theme. Resolves with the SVG (a copy to put in the page), or
 * 'failed' when it doesn't parse or can't be drawn: then the source is shown as it is.
 * `width` is the room there is for it, 0 while there is none (the wide panel covers the chat).
 */
export function drawDiagram(
  paint: Paint,
  source: string,
  inks: Inks,
  width: number,
): Promise<SVGSVGElement | 'failed'> {
  const key = keyOf(paint, source)
  const before = keptDiagram(paint, source)
  if (before) return Promise.resolve(before)
  if (loadsSomething(source)) {
    keep(key, 'failed')
    return Promise.resolve('failed')
  }
  const job = turn.then(async (): Promise<SVGSVGElement | 'failed'> => {
    const again = keptDiagram(paint, source)
    if (again) return again
    const id = `yl-mermaid-${++made}`
    // Mermaid measures what it draws, so it draws in the page: on a desk where nothing moves
    // (code.css), as it measures a shape in the same breath it puts it in its place.
    const desk = document.createElement('div')
    desk.className = 'f-mermaid-desk'
    document.body.append(desk)
    try {
      const mermaid = await load()
      await lettersLoaded(inks.font, source)
      const across = widths.get(source) ?? (width > 0 ? width : FULL)
      // Kept only from a column that is there, not from one covered or still sliding open.
      if (width >= NARROWEST) put(widths, source, across)
      mermaid.initialize(configFor(paint.startsWith('dark') ? 'dark' : 'light', inks, across))
      const handed = protectLabels(source)
      if (!(await mermaid.parse(handed, { suppressErrors: true }))) {
        keep(key, 'failed')
        return 'failed'
      }
      const { svg } = await mermaid.render(id, handed, desk)
      const drawn = clean(svg)
      keep(key, drawn ?? 'failed')
      return drawn ? (drawn.cloneNode(true) as SVGSVGElement) : 'failed'
    } catch {
      keep(key, 'failed')
      return 'failed'
    } finally {
      // With whatever Mermaid left on it when a drawing throws.
      desk.remove()
    }
  })
  turn = job.catch(() => {})
  return job
}

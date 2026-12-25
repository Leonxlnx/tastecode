/**
 * Colours for a code block in a chat (CodeBlock.tsx): the language a fence names, read with
 * the CodeMirror grammars the Files editor already ships (`@codemirror/language-data`), each
 * loaded only when a block first needs it. Nothing here is in the window's first load: the
 * grammars' list and `@lezer/highlight` come in with the first block that's painted. No
 * WASM and no regex engine of a highlighter's own (the page's CSP allows neither).
 *
 * A block is painted once its fence closes, and while it's still arriving at most once every
 * `STREAM_MS` (Painter): never once per piece of text, which comes hundreds of times a second
 * (AGENTS.md: the per-delta path). Painting is queued, one block per task, so opening a long
 * chat full of code doesn't hold the window up; and kept, so a block drawn again (a chat
 * opened again, a remount) takes its colours from what was painted before.
 */

import { recolourFrom } from './code-lines'

// Holds the painted blocks and the wrap choice: a hot update reloads the page instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** A run of a block's text and the class it's drawn with ('' for none). */
export type Piece = readonly [text: string, kind: string]

/** What a block was painted as: for which language and text. `pieces` cover the text from
    `from` on (a block still arriving is painted again only from near its end, code-lines.ts);
    `whole`: the block had closed, so its last line is complete too. */
export type Painted = {
  lang: string
  text: string
  pieces: readonly Piece[]
  from?: number
  whole?: boolean
}

/** How long a block that's still arriving waits between two paintings: less than the words take
    to show after they arrive (reveal-clock.ts, 100 ms at least), so they show in their colours. */
export const STREAM_MS = 80
/** A long block takes longer to read, so it waits longer: once more for every so many
    characters, up to `STREAM_MAX_MS`. */
const STREAM_CHARS = 8_000
const STREAM_MAX_MS = 400
export const streamWait = (length: number, wait = STREAM_MS) =>
  Math.min(Math.max(wait, STREAM_MAX_MS), wait * (1 + Math.floor(length / STREAM_CHARS)))

/** Longer than this, a block stays plain: reading it would hold the window up. */
export const MAX_PAINT = 200_000

/** How much painted text is kept for blocks drawn again (characters, about 8 MB). */
const KEEP_CHARS = 4_000_000

/** The names agents give fences most: the language's name (CodeMirror's, which the label
    shows) and the file a download makes. Others are looked up in CodeMirror's list once
    it's loaded. */
const KNOWN: Record<string, readonly [name: string, file: string]> = {}
/** Fence words for plain text: no grammar paints them. */
const PLAIN_WORDS = 'text txt plain plaintext'
const PLAIN = new Set(PLAIN_WORDS.split(' '))
for (const [name, file, words] of [
  ['TypeScript', 'code.ts', 'ts typescript mts cts'],
  ['TSX', 'code.tsx', 'tsx'],
  ['JavaScript', 'code.js', 'js javascript mjs cjs node'],
  ['JSX', 'code.jsx', 'jsx'],
  ['JSON', 'code.json', 'json jsonc json5'],
  ['Python', 'code.py', 'py python python3'],
  ['Shell', 'code.sh', 'sh bash zsh shell console shellsession shell-session'],
  ['PowerShell', 'code.ps1', 'ps1 powershell pwsh ps'],
  ['Rust', 'code.rs', 'rs rust'],
  ['Go', 'code.go', 'go golang'],
  ['CSS', 'code.css', 'css'],
  ['SCSS', 'code.scss', 'scss'],
  ['HTML', 'code.html', 'html htm xhtml'],
  ['XML', 'code.xml', 'xml svg'],
  ['Markdown', 'code.md', 'md markdown'],
  ['YAML', 'code.yaml', 'yaml yml'],
  ['TOML', 'code.toml', 'toml'],
  ['SQL', 'code.sql', 'sql'],
  ['Diff', 'code.diff', 'diff patch'],
  ['Java', 'code.java', 'java'],
  ['Kotlin', 'code.kt', 'kt kotlin'],
  ['Swift', 'code.swift', 'swift'],
  ['C', 'code.c', 'c h'],
  ['C++', 'code.cpp', 'cpp c++ cc cxx hpp'],
  ['C#', 'code.cs', 'cs csharp c#'],
  ['Ruby', 'code.rb', 'rb ruby'],
  ['PHP', 'code.php', 'php'],
  ['Dockerfile', 'Dockerfile', 'dockerfile docker'],
  ['Lua', 'code.lua', 'lua'],
  // Said as for a fence with no word. CodeMirror's list gives LaTeX the extension "text".
  ['Plain text', 'code.txt', PLAIN_WORDS],
] as const)
  for (const word of words.split(' ')) KNOWN[word] = [name, file]

/** A grammar's reader; it reads a piece at a time (`advance`), so a long text can wait its turn. */
type Reader = { startParse(text: string): { advance(): unknown } }

type Grammar = {
  name: string
  extensions: readonly string[]
  load: () => Promise<{ language: { parser: Reader } }>
}

type Engine = {
  find(word: string): Grammar | null
  paint(grammar: Grammar, text: string, from?: number): Promise<Piece[]>
}

/** How long reading may hold the window before it lets it draw and answer. */
const SLICE_MS = 8
/** How much text is given its colours at once, once it is read. */
const SLICE_CHARS = 16_000

/** The window's next free moment (a busy one is waited for at most this long). */
const freeMoment = () =>
  new Promise<void>((resolve) => {
    counted.waits++
    if (typeof requestIdleCallback === 'function')
      requestIdleCallback(() => resolve(), { timeout: 100 })
    else setTimeout(resolve, 0)
  })

/** Reads a text in slices of `SLICE_MS`, each in a free moment of the window. */
async function readInSlices(parser: Reader, text: string): Promise<unknown> {
  const reading = parser.startParse(text)
  let since = performance.now()
  for (;;) {
    const tree = reading.advance()
    if (tree) return tree
    if (performance.now() - since < SLICE_MS) continue
    await freeMoment()
    since = performance.now()
  }
}

let engine: Promise<Engine> | null = null
/** The list of grammars, once it's here: names for the less common languages. */
let loaded: Engine | null = null

/** CodeMirror's grammars and the tree painter, loaded with the first block painted. */
function loadEngine(): Promise<Engine> {
  engine ??= Promise.all([import('@codemirror/language-data'), import('@lezer/highlight')]).then(
    ([{ languages }, { highlightTree, tagHighlighter, tags: t }]) => {
      // One class per kind of word; chat's code.css gives each its ink. The kinds follow the
      // Files editor's colours (panel/CodeEditor.tsx), so the two can share a palette.
      const classes = tagHighlighter([
        {
          tag: [
            t.keyword,
            t.controlKeyword,
            t.moduleKeyword,
            t.operatorKeyword,
            t.definitionKeyword,
            t.modifier,
            t.self,
          ],
          class: 'f-code-k',
        },
        { tag: [t.string, t.special(t.string), t.character], class: 'f-code-s' },
        { tag: [t.regexp, t.escape], class: 'f-code-r' },
        { tag: [t.number, t.bool, t.null, t.atom, t.unit], class: 'f-code-n' },
        { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: 'f-code-c' },
        {
          tag: [t.typeName, t.className, t.namespace, t.tagName, t.angleBracket],
          class: 'f-code-t',
        },
        { tag: t.attributeName, class: 'f-code-a' },
        { tag: t.propertyName, class: 'f-code-pr' },
        {
          tag: [
            t.function(t.variableName),
            t.function(t.propertyName),
            t.definition(t.variableName),
            t.definition(t.function(t.variableName)),
          ],
          class: 'f-code-f',
        },
        {
          tag: [
            t.operator,
            t.punctuation,
            t.separator,
            t.bracket,
            t.meta,
            t.documentMeta,
            t.annotation,
          ],
          class: 'f-code-p',
        },
        { tag: t.heading, class: 'f-code-h' },
        { tag: t.strong, class: 'f-code-b' },
        { tag: t.emphasis, class: 'f-code-i' },
        { tag: [t.link, t.url], class: 'f-code-u' },
        { tag: t.strikethrough, class: 'f-code-x' },
        { tag: t.invalid, class: 'f-code-bad' },
        { tag: t.inserted, class: 'f-code-add' },
        { tag: t.deleted, class: 'f-code-del' },
      ])
      const list = languages as unknown as Grammar[]
      const byName = new Map<string, Grammar>()
      for (const grammar of list) {
        byName.set(grammar.name.toLowerCase(), grammar)
        for (const alias of (grammar as { alias?: readonly string[] }).alias ?? [])
          if (!byName.has(alias)) byName.set(alias, grammar)
      }
      const made: Engine = {
        find(word) {
          const key = word.toLowerCase()
          if (PLAIN.has(key)) return null
          const known = KNOWN[key]
          return (
            byName.get(known ? known[0].toLowerCase() : key) ??
            list.find((grammar) => grammar.extensions.includes(key)) ??
            null
          )
        },
        async paint(grammar, text, from = 0) {
          const { language } = await grammar.load()
          const tree = (await readInSlices(language.parser, text)) as Parameters<
            typeof highlightTree
          >[0]
          const pieces: Piece[] = []
          let at = from
          const put = (to: number, kind: string) => {
            if (to <= at) return
            const last = pieces.at(-1)
            // Next to one drawn the same: one run.
            if (last && last[1] === kind)
              pieces[pieces.length - 1] = [last[0] + text.slice(at, to), kind]
            else pieces.push([text.slice(at, to), kind])
            at = to
          }
          let since = performance.now()
          for (let start = from; start < text.length; start += SLICE_CHARS) {
            if (performance.now() - since >= SLICE_MS) {
              await freeMoment()
              since = performance.now()
            }
            highlightTree(
              tree,
              classes,
              (first, end, kind) => {
                put(first, '')
                put(end, kind)
              },
              start,
              Math.min(text.length, start + SLICE_CHARS),
            )
          }
          put(text.length, '')
          return pieces
        },
      }
      loaded = made
      return made
    },
  )
  engine.catch(() => {
    // A chunk that didn't load (the app was updated under the window): try again next time.
    engine = null
  })
  return engine
}

/** The languages agents write most: their grammars wait for the first block, not it for them. */
const FIRST = ['ts', 'sh', 'json']
let warmed = false

/**
 * Gets what the first code block needs before there is one: the code's font at once (a chat
 * that opened before it had come drew its code in another font, and every line changed its
 * width when it did), the painter and the common grammars one at a time, in free moments.
 */
export function warmCode() {
  if (warmed) return
  warmed = true
  if (typeof document !== 'undefined')
    document.fonts?.load('400 12px "Geist Mono Variable"').catch(() => undefined)
  if (typeof requestIdleCallback !== 'function') return
  const idle = () =>
    new Promise<void>((resolve) => requestIdleCallback(() => resolve(), { timeout: 5000 }))
  void (async () => {
    await idle()
    const ready = await loadEngine()
    for (const word of FIRST) {
      await idle()
      await ready.find(word)?.load()
    }
  })().catch(() => {
    // Not here now: the first block loads it, as before.
  })
}

/** The language a fence names, said for a label: "TypeScript", "Shell"; the word as written
    for one not known; "Plain text" for none (the Files editor's words). */
export function labelOf(word: string): string {
  if (!word) return 'Plain text'
  const known = KNOWN[word.toLowerCase()]
  if (known) return known[0]
  return loaded?.find(word)?.name ?? word
}

/** The file a block downloads as: `code.ts`, or `code.txt` when the language isn't known. */
export function fileOf(word: string): string {
  const known = KNOWN[word.toLowerCase()]
  if (known) return known[1]
  const found = word ? loaded?.find(word) : null
  return `code.${found?.extensions[0] ?? 'txt'}`
}

/* ---------- Painted blocks, kept ---------- */

const kept = new Map<string, readonly Piece[]>()
let keptChars = 0
const keyOf = (lang: string, text: string) => `${lang.toLowerCase()}\u0000${text}`

function keep(lang: string, text: string, pieces: readonly Piece[]) {
  const key = keyOf(lang, text)
  if (kept.has(key)) return
  kept.set(key, pieces)
  keptChars += key.length
  // The oldest go first.
  for (const old of kept.keys()) {
    if (keptChars <= KEEP_CHARS || kept.size <= 1) break
    kept.delete(old)
    keptChars -= old.length
  }
}

/** A block's colours, if it was painted before. */
export function keptPaint(lang: string, text: string): readonly Piece[] | undefined {
  const key = keyOf(lang, text)
  const pieces = kept.get(key)
  if (pieces) {
    // Used again: newest.
    kept.delete(key)
    kept.set(key, pieces)
  }
  return pieces
}

/* ---------- Painting, one block per task ---------- */

let queue: Promise<unknown> = Promise.resolve()
/** Each painting in a task of its own, after the ones asked for before it. */
function queued<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(() => new Promise((resolve) => setTimeout(resolve, 0))).then(job)
  queue = next.catch(() => undefined)
  return next
}

/** How many blocks were painted, and how often reading one let the window go on (for the
    tests: none painted per piece of streamed text, a long one never read in one go). */
export const counted = { paints: 0, waits: 0 }

/**
 * A block's colours: null when it has no language, it's one not known, or it's too long.
 * `keepIt`: a finished block, kept for when it's drawn again (not every stage of one that's
 * still arriving).
 */
export async function paint(lang: string, text: string, keepIt = true, from = 0) {
  if (!lang || !text || text.length > MAX_PAINT) return null
  const before = from === 0 ? keptPaint(lang, text) : undefined
  if (before) return before
  const ready = await loadEngine()
  const grammar = ready.find(lang)
  if (!grammar) return null
  return queued(async () => {
    counted.paints++
    const pieces = await ready.paint(grammar, text, from)
    if (keepIt && from === 0) keep(lang, text, pieces)
    return pieces as readonly Piece[]
  })
}

/**
 * Decides when one block is painted. `want` is told every time its text changes (as it
 * streams, once per piece); `see` when it comes into view. A block out of view isn't painted;
 * a closed one is painted at once; one still arriving waits (`streamWait`) from the first change
 * after its last painting, then is painted as it is by then (the time doesn't start over on
 * every change, so the colours keep up as it streams).
 */
export class Painter {
  private lang = ''
  private text = ''
  private closed = false
  private visible = false
  /** The last painting: for what, and whether the block was finished (and so kept). */
  private done: { lang: string; text: string; kept: boolean } | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private running = false
  private dead = false

  constructor(
    private readonly onPaint: (painted: Painted) => void,
    private readonly run: typeof paint = paint,
    private readonly wait = STREAM_MS,
  ) {}

  want(lang: string, text: string, closed: boolean) {
    this.lang = lang
    this.text = text
    this.closed = closed
    this.kick()
  }

  see(visible: boolean) {
    this.visible = visible
    this.kick()
  }

  dispose() {
    this.dead = true
    clearTimeout(this.timer)
  }

  private kick() {
    if (this.dead || !this.visible || this.running || !this.lang) return
    const { done } = this
    if (done && done.lang === this.lang && done.text === this.text && (done.kept || !this.closed))
      return
    if (this.closed) {
      clearTimeout(this.timer)
      this.timer = undefined
      return void this.start()
    }
    this.timer ??= setTimeout(
      () => {
        this.timer = undefined
        void this.start()
      },
      streamWait(this.text.length, this.wait),
    )
  }

  private async start() {
    if (this.dead) return
    const { lang, text, closed, done } = this
    // A block still arriving is painted again only from a few lines before its end: the
    // lines before keep the colours they were shown in (code-lines.ts). A closed one whole,
    // to be kept for when it's drawn again.
    const from =
      !closed && done && done.lang === lang && text.startsWith(done.text)
        ? recolourFrom(done.text)
        : 0
    this.running = true
    let pieces: readonly Piece[] | null = null
    try {
      pieces = await this.run(lang, text, closed, from)
    } catch {
      // A grammar that didn't load: the block stays plain.
    }
    this.running = false
    if (this.dead) return
    this.done = { lang, text, kept: closed }
    if (pieces) this.onPaint({ lang, text, pieces, from, whole: closed })
    // What came in meanwhile.
    this.kick()
  }
}

/* ---------- Wrap, one choice for every block ---------- */

const WRAP_KEY = 'yolren.chat.codeWrap'
const wrapHeard = new Set<() => void>()
let wrapOn = (() => {
  try {
    return localStorage.getItem(WRAP_KEY) === 'on'
  } catch {
    return false
  }
})()

/** Whether code blocks wrap their long lines: one choice for all of them, kept. */
export const readWrap = () => wrapOn

export function setWrap(on: boolean) {
  wrapOn = on
  try {
    localStorage.setItem(WRAP_KEY, on ? 'on' : 'off')
  } catch {
    // Full or refused: it lasts until the window closes.
  }
  for (const heard of wrapHeard) heard()
}

export function onWrap(heard: () => void) {
  wrapHeard.add(heard)
  return () => void wrapHeard.delete(heard)
}

/* ---------- In view ---------- */

/** How far ahead of the visible part of its scroller a block counts as seen. */
const AHEAD = '600px 0px'
const watchers = new Map<Element | null, { observer: IntersectionObserver; count: number }>()
const seen = new Map<Element, { run: () => void; stop: () => void }>()

/** The nearest box around `el` that scrolls, or null for the window. */
function scrollerOf(el: Element): Element | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if (overflowY === 'auto' || overflowY === 'scroll') return at
  }
  return null
}

/**
 * Says once when `el` comes near its scroller's visible part (a long chat holds every block
 * at once: only those near the eye are painted). One observer per scroller. Where there's no
 * IntersectionObserver (a test), at once.
 */
export function whenSeen(el: Element, then: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    then()
    return () => {}
  }
  const root = scrollerOf(el)
  let watcher = watchers.get(root)
  if (!watcher) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const hit = entry.isIntersecting ? seen.get(entry.target) : undefined
          if (!hit) continue
          hit.stop()
          hit.run()
        }
      },
      { root, rootMargin: AHEAD },
    )
    watcher = { observer, count: 0 }
    watchers.set(root, watcher)
  }
  const held = watcher
  let watching = true
  // Seen, or gone: one less to watch, and the scroller's observer goes with its last.
  const stop = () => {
    if (!watching) return
    watching = false
    seen.delete(el)
    held.observer.unobserve(el)
    if (--held.count > 0) return
    held.observer.disconnect()
    if (watchers.get(root) === held) watchers.delete(root)
  }
  seen.set(el, { run: then, stop })
  held.count++
  held.observer.observe(el)
  return stop
}

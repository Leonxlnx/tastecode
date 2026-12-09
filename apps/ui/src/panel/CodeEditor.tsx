/**
 * Files' code editor: CodeMirror, loaded the first time a file opens (lazy() in Files.tsx),
 * in the panel's light look. Its language comes from the file's name, loaded when needed.
 * ⌘S saves (the viewer does the writing), ⌘F finds, ⌃G goes to a line.
 *
 * Under the code, a status bar: where the caret is (pressed, Go to line), what's selected,
 * the indentation (found from the file, and used when you type), the language and the
 * line ends.
 *
 * Select some lines and a small "Edit ⌘K" sits over them; that, or ⌘K, opens the agent
 * box in the code under them, those lines shaded while it's open: a field to say what to
 * change, the lines pushed down to make room. It's a block widget whose box is drawn by
 * React into the widget's element (a portal). Agents aren't wired up yet, so what's sent
 * is kept in the box with a note saying so.
 */
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  LanguageDescription,
  syntaxHighlighting,
} from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import {
  highlightSelectionMatches,
  search,
  searchKeymap,
  searchPanelOpen,
} from '@codemirror/search'
import {
  Compartment,
  countColumn,
  EditorState,
  StateEffect,
  StateField,
  Text,
  type EditorState as State,
} from '@codemirror/state'
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  showTooltip,
  tooltips,
  ViewPlugin,
  WidgetType,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import type { ChatItem, ChatSetup } from '@yolren/contracts'
import { editSetup } from '../chat/editSetup'
import { themedEditor } from '../features/theme/surfaces'
import { answerAsk, openChat, sendMessage, stopChat, useChat, useSummary } from '../chat/store'
import { RunningIcon, SendIcon, SideChatIcon } from '../icons'
import { bezier, reducedMotion } from '../pages/motion'
import { baseName, relativeTo } from '../paths'
import { Tip } from '../Tip'

const MAC = /Mac|iP/.test(navigator.platform)
/** Go to line's keys: ⌃G everywhere (⌘G is Find next on a Mac). */
const GOTO_KEYS = MAC ? '⌃G' : 'Ctrl+G'
/** Go to line fading away before it's taken out (desktop.css: yl-dd-out). */
const GOTO_CLOSE_MS = 100
/** How long the line you went to stays lit (panel.css: yl-line-flash). */
const FLASH_MS = 1100

/** The file's indentation: tabs, or spaces and how many (the step most lines take). */
function detectIndent(text: string): { tabs: boolean; size: number } {
  let tabbed = 0
  let spaced = 0
  let last = 0
  const steps = new Map<number, number>()
  for (const line of text.split('\n', 5000)) {
    if (!line.trim()) continue
    if (line[0] === '\t') {
      tabbed++
      continue
    }
    const width = /^ */.exec(line)![0].length
    if (width) spaced++
    const step = Math.abs(width - last)
    // One space is a comment's star or alignment, not a level.
    if (step > 1 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1)
    last = width
  }
  if (tabbed > spaced) return { tabs: true, size: 4 }
  let size = 2
  let most = 0
  for (const [step, count] of steps) if (count > most) [size, most] = [step, count]
  return { tabs: false, size }
}

/** Where the caret is, and what's selected. */
type Caret = { line: number; col: number; chars: number; ranges: number }

function caretOf(state: State): Caret {
  const { main, ranges } = state.selection
  const line = state.doc.lineAt(main.head)
  return {
    line: line.number,
    col: countColumn(line.text.slice(0, main.head - line.from), state.tabSize) + 1,
    chars: ranges.reduce((n, range) => n + range.to - range.from, 0),
    ranges: ranges.length,
  }
}

/* ---------- The line you went to, lit a moment ---------- */

/** Lines lit a moment: the one Go to line went to, or what the agent just changed (start of
    the first line to the start of the last). */
type Lit = { from: number; to: number; changed?: boolean }
const setFlash = StateEffect.define<Lit | null>()
const flash = StateField.define<Lit | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setFlash)) return effect.value
    return value !== null && tr.docChanged
      ? { ...value, from: tr.changes.mapPos(value.from), to: tr.changes.mapPos(value.to) }
      : value
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => {
      const lit = state.field(field)
      if (lit === null) return Decoration.none
      const first = state.doc.lineAt(Math.min(lit.from, state.doc.length)).number
      const last = state.doc.lineAt(Math.min(lit.to, state.doc.length)).number
      const marks = []
      for (let n = first; n <= Math.min(last, first + 400); n++)
        marks.push(
          Decoration.line({ class: lit.changed ? 'cm-yl-changed' : 'cm-yl-flash' }).range(
            state.doc.line(n).from,
          ),
        )
      return Decoration.set(marks)
    }),
})

/** Go to line: a small card over the code's top right. "12" or "12:5"; Enter goes. */
function GoToLine({
  lines,
  closing,
  onGo,
  onClose,
}: {
  lines: number
  closing: boolean
  onGo: (line: number, col: number) => void
  onClose: () => void
}) {
  const [value, setValue] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const match = /^\s*(\d+)\s*(?:[:,]\s*(\d+))?\s*$/.exec(value)
  const line = match ? Number(match[1]) : null
  const col = match?.[2] ? Number(match[2]) : 1
  const fits = line !== null && line >= 1 && line <= lines

  useEffect(() => {
    field.current?.focus()
  }, [])

  return (
    <div
      className="yl-goto"
      data-closing={closing || undefined}
      role="dialog"
      aria-label="Go to line"
      onBlur={(e) => {
        if (!document.hasFocus()) return
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose()
      }}
    >
      <input
        ref={field}
        className="yl-goto__field"
        value={value}
        inputMode="numeric"
        placeholder="Go to line"
        aria-invalid={!!value && !fits}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            if (fits) onGo(line, col)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }
        }}
      />
      <span className="yl-goto__note" aria-live="polite">
        {!value
          ? `Line 1–${lines.toLocaleString()}, or line:column`
          : fits
            ? `Line ${line.toLocaleString()}${col > 1 ? `, column ${col}` : ''}`
            : line === null
              ? 'A line number, like 12 or 12:5'
              : `There are ${lines.toLocaleString()} lines`}
      </span>
    </div>
  )
}

/** The agent box opening out, and folding away before it's taken out. */
const ASK_OPEN_MS = 300
const ASK_CLOSE_MS = 200
/** The find bar folding away. */
const FIND_CLOSE_MS = 180
/** The card growing or shrinking to what's in it (a line typed, an ask sent). */
const ASK_MORPH_MS = 260
const glideEase = bezier(0.25, 1, 0.5, 1)

/**
 * Glides an element's height (the agent box's fold), with the code below and its line
 * numbers moving as one. CodeMirror places the line numbers from its own measure, a frame
 * callback; driven in CSS they trailed the code by a frame. So each frame here asks for
 * the next one first, then sets the height and asks CodeMirror to measure: its callback,
 * asked for after this one, runs after it in the same frame and sees the new height.
 * `measure` also tells CodeMirror its content changed (it measures its lines only then).
 */
function glideHeight(
  el: HTMLElement,
  from: number,
  to: number,
  duration: number,
  measure: () => void,
  onDone: () => void,
) {
  const start = performance.now()
  let frame = 0
  const step = (now: number) => {
    const p = Math.min(1, (now - start) / duration)
    if (p < 1) frame = requestAnimationFrame(step)
    el.style.height = `${from + (to - from) * glideEase(p)}px`
    measure()
    if (p >= 1) onDone()
  }
  el.style.height = `${from}px`
  frame = requestAnimationFrame(step)
  return () => cancelAnimationFrame(frame)
}

/** What the viewer can ask of the editor. */
/** What the agent box needs to have an agent change the file (Files.tsx gives it). */
export type EditorAgent = {
  /** The project the file is in: where the agent works. */
  root: string
  /** Saves what's typed, so the agent sees it; false if that failed. */
  save(): Promise<boolean>
  /** Reads the file again after the agent changed it, into the editor; its text, or null. */
  reload(): Promise<string | null>
  /** Writes back what it was before the agent's change, into the editor too. */
  restore(text: string): Promise<boolean>
}

export type EditorHandle = {
  text(): string
  /** The text now on disk: changes are counted from it. */
  saved(text: string): void
  /** Replaces everything (the file read again), as saved. */
  load(text: string): void
  /** Opens the agent box on the selected lines, or the caret's. */
  ask(): void
  focus(): void
}

/* ---------- The agent box's place in the code ---------- */

/** The lines asked about, start of the first to end of the last. */
type Asked = { from: number; to: number }
const setAsked = StateEffect.define<Asked | null>()
const asked = StateField.define<Asked | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setAsked)) return effect.value
    if (value && tr.docChanged)
      return { from: tr.changes.mapPos(value.from), to: tr.changes.mapPos(value.to, 1) }
    return value
  },
})

/** The box under the lines: one element per editor, React draws into it. */
class AskWidget extends WidgetType {
  constructor(readonly el: HTMLElement) {
    super()
  }
  override eq(other: AskWidget) {
    return other.el === this.el
  }
  toDOM() {
    return this.el
  }
  // It opens from nothing: CodeMirror's guess of a line's height put the line numbers
  // a line low for its first frame.
  override get estimatedHeight() {
    return 0
  }
  // Its own field takes its keys and clicks, not the editor.
  override ignoreEvent() {
    return true
  }
}

const askDecorations = (el: HTMLElement) =>
  EditorView.decorations.compute([asked], (state) => {
    const range = state.field(asked)
    if (!range) return Decoration.none
    const first = state.doc.lineAt(range.from).number
    const last = state.doc.lineAt(range.to).number
    const marks = []
    for (let n = first; n <= last; n++)
      marks.push(Decoration.line({ class: 'cm-yl-asked' }).range(state.doc.line(n).from))
    marks.push(
      Decoration.widget({ widget: new AskWidget(el), block: true, side: 1 }).range(
        state.doc.line(last).to,
      ),
    )
    return Decoration.set(marks, true)
  })

/** The lines to ask about: the selection's (a selection ending at a line's very start
    leaves that line out), or the caret's. */
function linesOf(state: State): Asked {
  const { from, to } = state.selection.main
  const start = state.doc.lineAt(from)
  let end = state.doc.lineAt(to)
  if (to > from && to === end.from && end.number > start.number)
    end = state.doc.line(end.number - 1)
  return { from: start.from, to: end.to }
}

/* ---------- "Edit ⌘K" over a selection ---------- */

const setPressing = StateEffect.define<boolean>()
const pressing = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPressing)) return effect.value
    return value
  },
})

/** While the pointer is down (a selection being drawn) the hint keeps out of the way. */
const watchPressing = EditorView.domEventHandlers({
  mousedown(_event, view) {
    view.dispatch({ effects: setPressing.of(true) })
    document.addEventListener(
      'mouseup',
      () => {
        if (view.dom.isConnected) view.dispatch({ effects: setPressing.of(false) })
      },
      { once: true },
    )
    return false
  },
})

function editHint(open: (view: EditorView) => void) {
  // One `create` for every showing: CodeMirror keeps a tooltip's element while its create
  // stays the same, so the pill comes in once and then just moves with the selection.
  const create = (view: EditorView) => {
    const dom = document.createElement('button')
    dom.className = 'cm-yl-hint'
    dom.type = 'button'
    dom.innerHTML = 'Edit <kbd>⌘K</kbd>'
    if (!/Mac|iP/.test(navigator.platform)) dom.innerHTML = 'Edit <kbd>Ctrl K</kbd>'
    // Pressed, it mustn't take the selection away first.
    dom.addEventListener('mousedown', (event) => {
      event.preventDefault()
      open(view)
    })
    return {
      dom,
      offset: { x: 0, y: 4 },
      // CodeMirror places it to a fraction of a pixel, and the layer its entrance runs on
      // snapped to the pixel grid as it ended, a small jump: it's put on whole device pixels.
      // Its entrance starts only now, once it knows which side of the selection it's on.
      positioned() {
        const snap = (px: string) =>
          `${Math.round(parseFloat(px) * devicePixelRatio) / devicePixelRatio}px`
        dom.style.top = snap(dom.style.top)
        dom.style.left = snap(dom.style.left)
        dom.dataset['placed'] = ''
      },
    }
  }
  const tips = (state: State): readonly Tooltip[] => {
    const range = state.selection.main
    const box = state.field(asked)
    // While a box is open it shows only for a selection outside its lines (pressed, that
    // box folds away and one opens here).
    const inOpen = box && range.from >= box.from && range.to <= box.to
    if (range.empty || state.field(pressing) || inOpen || state.readOnly) return []
    // At the end the selection was drawn to, which is in sight (its start may be scrolled
    // off, or be the top line with no room over it): under it when drawn downwards, over
    // it when drawn upwards. Drawn down to a line's start (a whole line, its break too),
    // under the line before.
    const down = range.head > range.anchor
    let at = range.head
    if (down && at > range.from && state.doc.lineAt(at).from === at) at -= 1
    return [
      {
        pos: at,
        above: !down,
        strictSide: false,
        arrow: false,
        create,
      },
    ]
  }
  return StateField.define<readonly Tooltip[]>({
    create: tips,
    update: (value, tr) =>
      tr.docChanged || tr.selection || tr.effects.length ? tips(tr.state) : value,
    provide: (field) => showTooltip.computeN([field], (state) => state.field(field)),
  })
}

/* ---------- Find ---------- */

/** The find bar folding away as it closes. CodeMirror takes it out at once (opening, it
    grows from nothing: panel.css), so it's put back as a still copy and folded to nothing,
    the code below rising with it. */
const findBarLeaves = ViewPlugin.fromClass(
  class {
    bar: HTMLElement | null = null
    update(update: ViewUpdate) {
      const was = searchPanelOpen(update.startState)
      if (searchPanelOpen(update.state)) {
        update.view.requestMeasure({
          read: (view) => {
            this.bar = view.dom.querySelector(':scope > .cm-panels-top:not([data-leaving])')
          },
        })
      } else if (was) {
        const bar = this.bar
        this.bar = null
        if (bar && !reducedMotion()) queueMicrotask(() => foldAway(update.view, bar))
      }
    }
  },
)

function foldAway(view: EditorView, bar: HTMLElement) {
  if (bar.isConnected || !view.dom.isConnected) return
  bar.dataset['leaving'] = ''
  bar.inert = true
  view.dom.insertBefore(bar, view.scrollDOM)
  const height = bar.getBoundingClientRect().height
  const gone = () => bar.remove()
  bar
    .animate(
      [
        { height: `${height}px`, opacity: 1 },
        { height: '0px', opacity: 0 },
      ],
      { duration: FIND_CLOSE_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
    )
    .finished.then(gone, gone)
}

/* ---------- Look ---------- */

const look = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--nd-text)',
    backgroundColor: 'var(--nd-main-bg)',
    fontSize: '12px',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '19px',
    scrollbarWidth: 'thin',
    scrollbarColor: 'rgb(0 0 0 / 14%) transparent',
  },
  '.cm-content': { padding: '2px 0 28px', caretColor: 'var(--nd-text)' },
  '.cm-line': { padding: '0 28px 0 2px' },
  '.cm-gutters': {
    backgroundColor: 'var(--nd-main-bg)',
    color: '#b2b3b9',
    border: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px 0 16px', minWidth: '44px' },
  '.cm-activeLine': { backgroundColor: 'rgb(0 0 0 / 2.5%)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--nd-text-2)' },
  '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
  '&:not(.cm-focused) .cm-activeLineGutter': { color: '#b2b3b9' },
  '.cm-cursor, .cm-dropCursor': { borderLeft: '1.5px solid var(--nd-text)' },
  '.cm-selectionBackground': { backgroundColor: 'rgb(17 17 17 / 8%)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'rgb(17 17 17 / 11%)',
  },
  '.cm-selectionMatch': { backgroundColor: 'rgb(17 17 17 / 6%)' },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'rgb(17 17 17 / 8%)',
    outline: 'none',
  },
  '.cm-searchMatch': {
    backgroundColor: 'rgb(17 17 17 / 8%)',
    outline: '1px solid rgb(17 17 17 / 18%)',
    borderRadius: '2px',
  },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgb(17 17 17 / 18%)' },
  // Over the active line's rules, which clear it once the box's field has focus.
  '&.cm-editor .cm-line.cm-yl-asked': { backgroundColor: '#f3f4f6' },
  '.cm-tooltip': { border: 'none', backgroundColor: 'transparent' },
  // Find: a quiet bar over the code.
  '.cm-panels': {
    backgroundColor: 'var(--nd-main-bg)',
    color: 'var(--nd-text)',
    fontFamily: 'var(--font-ui)',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid #ececef' },
  '.cm-search': {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    padding: '8px 12px',
    fontSize: '12px',
  },
  '.cm-search br': { display: 'none' },
  '.cm-search label': {
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    color: 'var(--nd-text-2)',
  },
  '.cm-textfield': {
    height: '26px',
    margin: '0',
    padding: '0 8px',
    border: 'none',
    borderRadius: '8px',
    backgroundColor: '#f3f4f6',
    color: 'var(--nd-text)',
    font: '400 12px var(--font-ui)',
    outline: 'none',
  },
  '.cm-button': {
    height: '26px',
    margin: '0',
    padding: '0 9px',
    border: 'none',
    borderRadius: '8px',
    backgroundImage: 'none',
    backgroundColor: 'transparent',
    color: 'var(--nd-text-2)',
    font: '500 12px var(--font-ui)',
  },
  '.cm-button:hover': { backgroundColor: '#f3f4f6', color: 'var(--nd-text)' },
  '.cm-search [name=close]': {
    marginLeft: 'auto',
    padding: '0 6px',
    color: 'var(--nd-text-3)',
    fontSize: '16px',
  },
})

/** Syntax in a few quiet inks: no orange, nothing loud. */
const colours = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: '#7a3eb1' },
  { tag: [t.definitionKeyword, t.modifier, t.self], color: '#7a3eb1' },
  { tag: [t.string, t.special(t.string), t.character], color: '#2c7a4b' },
  { tag: [t.regexp, t.escape], color: '#a1356b' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: '#2257b8' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#9a9ca3' },
  { tag: [t.typeName, t.className, t.namespace], color: '#0e6f7d' },
  { tag: [t.tagName, t.angleBracket], color: '#0e6f7d' },
  { tag: [t.attributeName], color: '#6347b5' },
  { tag: [t.propertyName], color: '#33415c' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#1d1d1f' },
  {
    tag: [t.definition(t.variableName), t.definition(t.function(t.variableName))],
    color: '#1d1d1f',
  },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: '#6b6e76' },
  { tag: [t.meta, t.documentMeta, t.annotation], color: '#6b6e76' },
  { tag: t.heading, fontWeight: '600', color: '#1d1d1f' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: '#2257b8', textDecoration: 'underline' },
  { tag: t.url, color: '#2257b8' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.invalid, color: '#c42b1c' },
  { tag: [t.inserted], color: '#2c7a4b' },
  { tag: [t.deleted], color: '#c42b1c' },
])

/* ---------- The editor ---------- */

export default function CodeEditor({
  ref,
  path,
  text,
  readOnly,
  autoFocus = false,
  onDirty,
  onSave,
  agent,
}: {
  ref: Ref<EditorHandle>
  /** For its language (the component is keyed by it: a new file, a new editor). */
  path: string
  /** What it opens with. */
  text: string
  readOnly: boolean
  /** Takes the keys as it opens. */
  autoFocus?: boolean
  onDirty: (dirty: boolean) => void
  onSave: () => void
  /** Where the agent box's asks go; without it the box says agents aren't here. */
  agent?: EditorAgent
}) {
  const box = useRef<HTMLDivElement>(null)
  // Found once from what it opens with.
  const [indent] = useState(() => detectIndent(text))
  const [crlf] = useState(() => text.includes('\r\n'))
  const [caret, setCaret] = useState<Caret>({ line: 1, col: 1, chars: 0, ranges: 1 })
  const [lineCount, setLineCount] = useState(() => text.split(/\r\n?|\n/).length)
  const [goto, setGoto] = useState<'open' | 'closing' | null>(null)
  const flashTimer = useRef(0)
  const view = useRef<EditorView | null>(null)
  const saved = useRef<Text | null>(null)
  const latest = useRef({ onDirty, onSave, closeAsk: () => {}, openGoto: () => {} })
  // The agent box's element in the code, and the lines it's about (1-based) while open.
  const [askEl] = useState(() => {
    const el = document.createElement('div')
    el.className = 'cm-yl-ask'
    return el
  })
  // `run`: one per opening, so a box opened right after another folded is a fresh one.
  const [lines, setLines] = useState<{ first: number; last: number; run: number } | null>(null)
  const runs = useRef(0)
  // Asked about other lines while a box is open: it folds away first, then this opens.
  const afterFold = useRef<(() => void) | null>(null)
  // Folding away (it, and the lines' grey), then gone.
  const [closing, setClosing] = useState(false)
  // The box's height glide under way (opening or folding), to stop.
  const gliding = useRef<(() => void) | null>(null)
  const folding = useRef(false)

  /** Tells CodeMirror the box's height changed, and has it measure. */
  const remeasure = (editor: EditorView) => {
    askEl.dataset['h'] = String(askEl.getBoundingClientRect().height)
    editor.requestMeasure()
  }

  const stopClosing = (editor: EditorView) => {
    if (!folding.current) return
    folding.current = false
    gliding.current?.()
    gliding.current = null
    delete editor.dom.dataset['askClosing']
    setClosing(false)
  }

  const closeAsk = () => {
    const editor = view.current
    if (!editor || !editor.state.field(asked) || folding.current) return
    editor.focus()
    const box = askEl.querySelector<HTMLElement>('.yl-ask')
    if (reducedMotion() || !box) return editor.dispatch({ effects: setAsked.of(null) })
    gliding.current?.()
    folding.current = true
    setClosing(true)
    editor.dom.dataset['askClosing'] = ''
    gliding.current = glideHeight(
      box,
      box.getBoundingClientRect().height,
      0,
      ASK_CLOSE_MS,
      () => remeasure(editor),
      () => {
        gliding.current = null
        stopClosing(editor)
        editor.dispatch({ effects: setAsked.of(null) })
        const next = afterFold.current
        afterFold.current = null
        next?.()
      },
    )
  }

  // Opening: from nothing to its height, then left to size itself (it grows as you write).
  const run = lines?.run ?? 0
  useLayoutEffect(() => {
    const editor = view.current
    const box = askEl.querySelector<HTMLElement>('.yl-ask')
    if (!run || !editor || !box || reducedMotion()) return
    const height = box.getBoundingClientRect().height
    gliding.current = glideHeight(
      box,
      0,
      height,
      ASK_OPEN_MS,
      () => remeasure(editor),
      () => {
        gliding.current = null
        box.style.height = ''
      },
    )
  }, [run])

  const openGoto = () => setGoto('open')

  const closeGoto = (refocus = true) => {
    setGoto((now) => (now === 'open' ? 'closing' : now))
    window.setTimeout(() => setGoto((now) => (now === 'closing' ? null : now)), GOTO_CLOSE_MS)
    if (refocus) view.current?.focus()
  }

  const goToLine = (number: number, col: number) => {
    const editor = view.current
    if (!editor) return
    const line = editor.state.doc.line(Math.min(number, editor.state.doc.lines))
    const at = line.from + Math.min(Math.max(0, col - 1), line.length)
    closeGoto(false)
    editor.dispatch({
      selection: { anchor: at },
      effects: [
        EditorView.scrollIntoView(at, { y: 'center' }),
        setFlash.of({ from: line.from, to: line.from }),
      ],
    })
    editor.focus()
    clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => {
      if (view.current === editor) editor.dispatch({ effects: setFlash.of(null) })
    }, FLASH_MS)
  }

  useEffect(() => {
    latest.current = { onDirty, onSave, closeAsk, openGoto }
  })

  const openAsk = (editor: EditorView) => {
    const range = linesOf(editor.state)
    const head = editor.state.selection.main.head
    const show = () => editor.dispatch({ effects: setAsked.of(range), selection: { anchor: head } })
    const open = editor.state.field(asked)
    // Other lines than the open box's: it folds away (or goes on folding), then this one
    // opens out under its lines.
    if (open && (open.from !== range.from || open.to !== range.to) && !reducedMotion()) {
      afterFold.current = show
      if (!folding.current) closeAsk()
      return
    }
    afterFold.current = null
    stopClosing(editor)
    show()
  }

  useEffect(() => {
    const parent = box.current
    if (!parent) return
    const language = new Compartment()
    const theme = themedEditor([syntaxHighlighting(colours), look])
    const editor = new EditorView({
      parent,
      state: EditorState.create({
        doc: text,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightSelectionMatches(),
          search({ top: true }),
          findBarLeaves,
          // Typing indents as the file does.
          indentUnit.of(indent.tabs ? '\t' : ' '.repeat(indent.size)),
          EditorState.tabSize.of(indent.size),
          // A file with Windows line ends keeps them when it's saved.
          crlf ? EditorState.lineSeparator.of('\r\n') : [],
          flash,
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          theme.extension,
          language.of([]),
          asked,
          askDecorations(askEl),
          pressing,
          watchPressing,
          editHint(openAsk),
          // Tooltips stay in the code's box: with no room on their side they turn to the
          // other, rather than hang out past the editor's edge and be cut off.
          tooltips({ tooltipSpace: (target) => target.scrollDOM.getBoundingClientRect() }),
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                latest.current.onSave()
                return true
              },
            },
            {
              key: 'Mod-k',
              preventDefault: true,
              run: (target) => {
                if (!target.state.readOnly) openAsk(target)
                return true
              },
            },
            {
              key: 'Escape',
              run: (target) => {
                if (!target.state.field(asked)) return false
                afterFold.current = null
                latest.current.closeAsk()
                return true
              },
            },
            // Before the search keys, where Ctrl-G is Find next off a Mac.
            {
              key: 'Ctrl-g',
              preventDefault: true,
              run: () => {
                latest.current.openGoto()
                return true
              },
            },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && saved.current)
              latest.current.onDirty(!update.state.doc.eq(saved.current))
            if (update.docChanged) setLineCount(update.state.doc.lines)
            if (update.docChanged || update.selectionSet) {
              const next = caretOf(update.state)
              setCaret((now) =>
                now.line === next.line &&
                now.col === next.col &&
                now.chars === next.chars &&
                now.ranges === next.ranges
                  ? now
                  : next,
              )
            }
            const before = update.startState.field(asked)
            const now = update.state.field(asked)
            if (before !== now) {
              if (now && !before) runs.current++
              setLines(
                now && {
                  first: update.state.doc.lineAt(now.from).number,
                  last: update.state.doc.lineAt(now.to).number,
                  run: runs.current,
                },
              )
            }
          }),
        ],
      }),
    })
    view.current = editor
    const unfollow = theme.follow(editor)
    saved.current = editor.state.doc
    if (autoFocus) editor.focus()
    // Its language, once loaded.
    const name = baseName(path)
    const found = LanguageDescription.matchFilename(languages, name)
    let alive = true
    if (found)
      void found.load().then((support) => {
        if (alive) editor.dispatch({ effects: language.reconfigure(support) })
      })
    // The box spans what shows of the code, not the longest line, and stays in view when
    // the code is scrolled sideways (sticky past the gutter); it grows as things are sent
    // in it, so the editor measures again.
    const gutters = editor.dom.querySelector<HTMLElement>('.cm-gutters')
    const watch = new ResizeObserver(() => {
      const left = gutters?.offsetWidth ?? 0
      editor.dom.style.setProperty('--yl-ask-left', `${left}px`)
      editor.dom.style.setProperty('--yl-ask-w', `${editor.scrollDOM.clientWidth - left}px`)
      // CodeMirror measures its lines again (and moves the line numbers) only when its
      // content's height changes, which on a short file it doesn't: the content is held at
      // the editor's height. A change in the content tells it to, frame by frame as the box
      // opens and folds.
      remeasure(editor)
    })
    watch.observe(askEl)
    watch.observe(editor.scrollDOM)
    if (gutters) watch.observe(gutters)
    return () => {
      alive = false
      unfollow()
      clearTimeout(flashTimer.current)
      gliding.current?.()
      watch.disconnect()
      editor.destroy()
      view.current = null
    }
    // Made once per file (keyed by path); later text comes through load().
  }, [])

  useImperativeHandle(ref, () => ({
    text: () => view.current?.state.doc.toString() ?? '',
    saved(now) {
      const editor = view.current
      if (!editor) return
      const doc = editor.state.doc
      saved.current = editor.state.sliceDoc() === now ? doc : Text.of(now.split(/\r\n?|\n/))
      latest.current.onDirty(!doc.eq(saved.current))
    },
    load(now) {
      const editor = view.current
      if (!editor) return
      // Only what changed is replaced, so the agent box, the caret and the scroll keep to
      // their lines.
      const was = editor.state.doc.toString()
      if (was !== now) {
        let head = 0
        const most = Math.min(was.length, now.length)
        while (head < most && was[head] === now[head]) head++
        let tail = 0
        while (tail < most - head && was[was.length - 1 - tail] === now[now.length - 1 - tail])
          tail++
        editor.dispatch({
          changes: {
            from: head,
            to: was.length - tail,
            insert: now.slice(head, now.length - tail),
          },
        })
      }
      saved.current = editor.state.doc
      latest.current.onDirty(false)
    },
    ask() {
      const editor = view.current
      if (!editor || editor.state.readOnly) return
      openAsk(editor)
    },
    focus: () => view.current?.focus(),
  }))

  const name = baseName(path)
  const language = LanguageDescription.matchFilename(languages, name)?.name ?? 'Plain text'

  return (
    <>
      <div ref={box} className="yl-editor" />
      {lines &&
        createPortal(
          <AskBox
            key={lines.run}
            lines={lines}
            path={path}
            agent={agent}
            text={() => view.current?.state.doc.toString() ?? ''}
            dirty={() => {
              const editor = view.current
              return Boolean(editor && saved.current && !editor.state.doc.eq(saved.current))
            }}
            onChanged={(before, after) => {
              const editor = view.current
              if (editor) lightChange(editor, before, after)
            }}
            closing={closing}
            onResize={() => {
              if (view.current) remeasure(view.current)
            }}
            onClose={() => {
              afterFold.current = null
              closeAsk()
            }}
          />,
          askEl,
        )}
      {goto && (
        <GoToLine
          lines={lineCount}
          closing={goto === 'closing'}
          onGo={goToLine}
          onClose={() => closeGoto()}
        />
      )}
      <div className="yl-status">
        <button
          className="yl-status__item"
          aria-label={`Line ${caret.line}, column ${caret.col}. Go to line`}
          aria-expanded={goto === 'open'}
          onClick={() => (goto === 'open' ? closeGoto() : openGoto())}
        >
          Ln {caret.line.toLocaleString()}, Col {caret.col}
          <Tip label="Go to line" keys={GOTO_KEYS} above />
        </button>
        {caret.ranges > 1 ? (
          <span className="yl-status__text">{caret.ranges} selections</span>
        ) : (
          caret.chars > 0 && (
            <span className="yl-status__text">({caret.chars.toLocaleString()} selected)</span>
          )
        )}
        <span className="yl-status__gap" />
        <span className="yl-status__text">
          {indent.tabs ? `Tab size: ${indent.size}` : `Spaces: ${indent.size}`}
        </span>
        <span className="yl-status__text">{language}</span>
        <span className="yl-status__text">{crlf ? 'CRLF' : 'LF'}</span>
        {readOnly && <span className="yl-status__text">Read only</span>}
      </div>
    </>
  )
}

/** How long what the agent changed stays lit. */
const CHANGE_FLASH_MS = 1800

/** Lights the lines the agent changed (the first to the last that differ), and brings them
    into sight. */
function lightChange(editor: EditorView, before: string, after: string) {
  const a = before.split('\n')
  const b = after.split('\n')
  let top = 0
  while (top < a.length && top < b.length && a[top] === b[top]) top++
  let end = 0
  while (
    end < a.length - top &&
    end < b.length - top &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++
  const last = Math.max(top, b.length - 1 - end)
  const doc = editor.state.doc
  if (top >= doc.lines) return
  const from = doc.line(top + 1).from
  const to = doc.line(Math.min(doc.lines, last + 1)).from
  editor.dispatch({
    effects: [
      EditorView.scrollIntoView(from, { y: 'nearest' }),
      setFlash.of({ from, to, changed: true }),
    ],
  })
  window.setTimeout(() => {
    if (editor.state.field(flash)?.from === from) editor.dispatch({ effects: setFlash.of(null) })
  }, CHANGE_FLASH_MS)
}

/** What the agent's told about an ask: the lines, as they read now, and the ask. */
function promptOf(file: string, where: string, said: string, lines: string) {
  const shown = lines.split('\n').slice(0, 80).join('\n')
  return [
    `In ${file}, ${where} (selected in the editor), currently:`,
    '```',
    shown,
    '```',
    '',
    said,
    '',
    "Make this change in that file, around those lines. Don't change other files, don't run commands and don't ask questions. Then say in one short sentence what you changed.",
  ].join('\n')
}

/** An ask in the box and how it went. */
type Ask = {
  text: string
  /** The file before the agent changed it, to undo. */
  before: string
  state: 'working' | 'done' | 'same' | 'kept' | 'undone' | 'failed'
  reply?: string
  error?: string
}

/** The agent box: what to change about these lines. A white card for the ask, resting on
    a grey tray that names the lines and holds the keys (the model picker's info card is
    built the same way). An ask goes to an agent of its own (a chat of the `inline` kind,
    kept out of the sidebar), which edits the file; the file is read again, what changed is
    lit, and the card offers Undo or Keep. Asks after it go to the same agent. */
function AskBox({
  lines,
  path,
  agent,
  text,
  dirty,
  onChanged,
  closing,
  onResize,
  onClose,
}: {
  lines: { first: number; last: number }
  path: string
  agent: EditorAgent | undefined
  /** The file as it is in the editor. */
  text: () => string
  /** Whether it has unsaved changes. */
  dirty: () => boolean
  /** The agent changed the file: from `before` to `after`. */
  onChanged: (before: string, after: string) => void
  closing: boolean
  /** Its height changed mid-glide: the code below is placed again. */
  onResize: () => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState('')
  const [asks, setAsks] = useState<Ask[]>([])
  const [chat, setChat] = useState<string | null>(null)
  // The editor's agent (chat/editSetup.ts): the one in use as the first ask goes; the asks
  // after it keep to it.
  const setup = useRef<ChatSetup | null>(null)
  const [problem, setProblem] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const card = useRef<HTMLDivElement>(null)
  // The card's height as last drawn (mid-glide too), where it's going, the asks it had,
  // and its glide.
  const drawn = useRef(0)
  const target = useRef(0)
  const asked = useRef(0)
  const morphing = useRef<(() => void) | null>(null)
  const finished = useRef(0)
  const one = lines.first === lines.last
  const where = one ? `line ${lines.first}` : `lines ${lines.first}–${lines.last}`
  const summary = useSummary(chat)
  const data = useChat(chat)
  const working = summary?.state === 'running' || summary?.state === 'waiting'
  const asking = data.items.find(
    (item): item is Extract<ChatItem, { kind: 'tool' }> =>
      item.kind === 'tool' && item.state === 'asking',
  )
  const turns = data.items.filter((item) => item.kind === 'turn')

  useEffect(() => {
    field.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (chat) openChat(chat)
  }, [chat])

  // A turn ended: the file is read again, and the ask says how it went.
  useEffect(() => {
    const at = asks.length - 1
    const ask = asks[at]
    const turn = turns[at]
    if (!ask || ask.state !== 'working' || !turn || turn.kind !== 'turn' || working) return
    if (finished.current > at) return
    finished.current = at + 1
    const from = data.items.findLastIndex((item) => item.kind === 'user')
    const reply = data.items
      .slice(from + 1)
      .flatMap((item) => (item.kind === 'text' ? [item.text.trim()] : []))
      .filter(Boolean)
      .join(' ')
    const settle = (change: Partial<Ask>) =>
      setAsks((all) => all.map((one, i) => (i === at ? { ...one, ...change } : one)))
    if (turn.state !== 'done') {
      settle({
        state: 'failed',
        reply,
        error:
          turn.state === 'stopped' ? 'Stopped.' : (turn.error ?? 'The agent stopped on an error.'),
      })
      return
    }
    void (agent?.reload() ?? Promise.resolve(null)).then((after) => {
      if (after === null)
        return settle({ state: 'failed', reply, error: 'Couldn’t read the file again.' })
      if (after === ask.before) return settle({ state: 'same', reply })
      onChanged(ask.before, after)
      settle({ state: 'done', reply })
    })
  })

  // A line typed (or taken out), an ask sent or answered: the card morphs from the height
  // it had to the one it needs, the tray, the code below and its line numbers going along.
  // A line typed is uncovered at the card's foot as it grows, the text above it still; an
  // ask sent comes in over the field, which rides down on the card's foot (data-anchor).
  // Send sits on the foot either way.
  const shape = `${asks.map((ask) => `${ask.state}${ask.reply?.length ?? 0}`).join()}|${asking?.id ?? ''}|${problem}`
  useLayoutEffect(() => {
    const box = card.current
    if (!box) return
    const was = drawn.current
    const sentNow = asked.current !== asks.length
    asked.current = asks.length
    const held = box.style.height
    box.style.height = ''
    const now = box.getBoundingClientRect().height
    // A letter typed that doesn't change where it's going: the glide carries on.
    if (morphing.current && Math.abs(now - target.current) < 0.5) {
      box.style.height = held
      return
    }
    morphing.current?.()
    morphing.current = null
    drawn.current = now
    target.current = now
    if (!was || Math.abs(was - now) < 0.5 || reducedMotion()) {
      delete box.dataset['anchor']
      return
    }
    if (sentNow) box.dataset['anchor'] = 'end'
    morphing.current = glideHeight(
      box,
      was,
      now,
      ASK_MORPH_MS,
      () => {
        drawn.current = parseFloat(box.style.height)
        onResize()
      },
      () => {
        morphing.current = null
        box.style.height = ''
        delete box.dataset['anchor']
      },
    )
  }, [draft, shape])
  useEffect(() => () => morphing.current?.(), [])

  const send = async () => {
    const said = draft.trim()
    if (!said || working) return
    if (!agent) {
      setProblem('Agents work on files in the desktop app.')
      return
    }
    if (dirty() && !(await agent.save())) {
      setProblem('Couldn’t save the file first, so the agent would miss your changes.')
      return
    }
    setProblem('')
    const before = text()
    const file = relativeTo(path, agent.root)
    const now = before
      .split('\n')
      .slice(lines.first - 1, lines.last)
      .join('\n')
    const words = promptOf(file, where, said, now)
    if (!chat || !setup.current) setup.current = editSetup()
    const id = chat
      ? sendMessage(chat, [{ text: words }], setup.current)
      : sendMessage(null, [{ text: words }], setup.current, agent.root, undefined, 'inline')
    setChat(id)
    // What's still offered on the last change is kept as it is.
    setAsks((all) => [
      ...all.map((ask) => (ask.state === 'done' ? { ...ask, state: 'kept' as const } : ask)),
      { text: said, before, state: 'working' },
    ])
    setDraft('')
  }

  const undo = async (at: number) => {
    const ask = asks[at]
    if (!ask || !agent) return
    const ok = await agent.restore(ask.before)
    setAsks((all) =>
      all.map((one, i) =>
        i === at
          ? {
              ...one,
              state: ok ? 'undone' : 'failed',
              ...(ok ? {} : { error: 'Couldn’t put it back.' }),
            }
          : one,
      ),
    )
  }

  return (
    <div
      className="yl-ask"
      data-closing={closing || undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="yl-ask__in">
        <div className="yl-ask__tray">
          <div ref={card} className="yl-ask__card">
            {(asks.length > 0 || problem) && (
              <div className="yl-ask__thread">
                {asks.map((ask, i) => (
                  <div key={i} className="yl-ask__turn">
                    <p className="yl-ask__said">{ask.text}</p>
                    {ask.state === 'working' &&
                      (asking ? (
                        <div className="yl-ask__status" data-asking="">
                          <span className="yl-ask__doing">{asking.title}</span>
                          <button
                            className="yl-ask__act yl-hov"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => chat && answerAsk(chat, asking.id, false)}
                          >
                            Deny
                          </button>
                          <button
                            className="yl-ask__act"
                            data-ink=""
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => chat && answerAsk(chat, asking.id, true)}
                          >
                            Allow
                          </button>
                        </div>
                      ) : (
                        <div className="yl-ask__status">
                          <RunningIcon kind="chase" />
                          <span className="yl-ask__doing yl-msg__thinking">
                            {data.info?.doing || 'Working on it'}
                          </span>
                          {chat && (
                            <button
                              className="yl-ask__act yl-hov"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => stopChat(chat)}
                            >
                              Stop
                            </button>
                          )}
                        </div>
                      ))}
                    {ask.reply && <p className="yl-ask__reply">{ask.reply}</p>}
                    {ask.state === 'done' && (
                      <div className="yl-ask__status" data-done="">
                        <span className="yl-ask__doing">Changed {where.split(' ')[0]} here</span>
                        <button
                          className="yl-ask__act yl-hov"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => void undo(i)}
                        >
                          Undo
                        </button>
                        <button
                          className="yl-ask__act"
                          data-ink=""
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setAsks((all) =>
                              all.map((one, j) => (j === i ? { ...one, state: 'kept' } : one)),
                            )
                            onClose()
                          }}
                        >
                          Keep
                        </button>
                      </div>
                    )}
                    {ask.state === 'same' && (
                      <p className="yl-ask__note">Nothing changed in this file.</p>
                    )}
                    {ask.state === 'undone' && <p className="yl-ask__note">Put back as it was.</p>}
                    {ask.state === 'failed' && <p className="yl-ask__note">{ask.error}</p>}
                  </div>
                ))}
                {problem && <p className="yl-ask__note">{problem}</p>}
              </div>
            )}
            <div className="yl-ask__row">
              <span className="yl-ask__icon" aria-hidden>
                <SideChatIcon size={14} />
              </span>
              <textarea
                ref={field}
                className="yl-ask__field"
                rows={1}
                value={draft}
                placeholder={asks.length ? 'Anything else?' : 'Describe the change…'}
                aria-label={`Ask an agent to change ${where}`}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <button
                className="yl-ask__send"
                aria-label="Send"
                data-ready={(!!draft.trim() && !working) || undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void send()}
              >
                <SendIcon size={14} />
              </button>
            </div>
          </div>
          <div className="yl-ask__foot">
            <span className="yl-ask__where">
              {one ? 'Line' : 'Lines'} {where.split(' ')[1]}
            </span>
            <span className="yl-ask__key">
              <kbd className="yl-dd__key">↵</kbd>
              Send
            </span>
            <button
              className="yl-ask__key"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onClose}
            >
              <kbd className="yl-dd__key">esc</kbd>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

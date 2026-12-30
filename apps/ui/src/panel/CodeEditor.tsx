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
  closeSearchPanel,
  highlightSelectionMatches,
  openSearchPanel,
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
import { AskedStep } from './AskedStep'
import {
  ENDING_WORD,
  endings,
  endingsOf,
  fileText,
  plainBreaks,
  setEndings,
  type LineEnding,
} from './endings'
import { findPanel } from './findPanel'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import type { ChatItem, ChatSetup } from '@yolren/contracts'
import { editSetup } from '../chat/editSetup'
import { answerAsk, openChat, sendMessage, stopChat, useChat, useSummary } from '../chat/store'
import { fenced } from '../engine/chat/fenced'
import { EDITOR_PLACE_END } from '../engine/core/dev'
import type { FileView } from '../host'
import { onHandedBack, takeAll, whenTaken } from '../features/answers/drafts'
import { keepDraft } from '../features/drafts/kept'
import { RunningIcon, SendIcon, SideChatIcon } from '../icons'
import { bezier, reducedMotion } from '../pages/motion'
import { baseName, relativeTo } from '../paths'
import { Tip } from '../Tip'

const MAC = /Mac|iP/.test(navigator.platform)
const GOTO_KEYS = MAC ? '⌃G' : 'Ctrl G'
const FIND_KEYS = MAC ? '⌘F' : 'Ctrl F'
/** Whether long lines wrap in the code view: one choice for every file, kept between starts. */
const WRAP_KEY = 'yolren.files.wrap'
const readWrap = () => {
  try {
    return localStorage.getItem(WRAP_KEY) === '1'
  } catch {
    return false
  }
}
const ENCODING_WORD = { 'windows-1252': 'Windows-1252' } as const
/** How often what is typed is kept while it goes on: the most a crash of the window can take. */
const KEEP_MS = 500
const GOTO_CLOSE_MS = 100
const FLASH_MS = 1100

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
    if (step > 1 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1)
    last = width
  }
  if (tabbed > spaced) return { tabs: true, size: 4 }
  let size = 2
  let most = 0
  for (const [step, count] of steps) if (count > most) [size, most] = [step, count]
  return { tabs: false, size }
}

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
          ? `Line 1–${lines.toLocaleString('en-US')}, or line:column`
          : fits
            ? `Line ${line.toLocaleString('en-US')}${col > 1 ? `, column ${col}` : ''}`
            : line === null
              ? 'A line number, like 12 or 12:5'
              : `There are ${lines.toLocaleString('en-US')} lines`}
      </span>
    </div>
  )
}

const ASK_OPEN_MS = 300
const ASK_CLOSE_MS = 200
const FIND_CLOSE_MS = 180
const ASK_MORPH_MS = 260
const glideEase = bezier(0.25, 1, 0.5, 1)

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

export type EditorAgent = {
  root: string
  save(): Promise<boolean>
  /** The file as the agent left it. It is in the editor now, unless something was typed there
      meanwhile (`shown` false): then the user is asked. Null: it can't be read. */
  reload(): Promise<{ text: string; shown: boolean } | null>
  /** Puts back what was there before the agent, if the file is still as the agent left it. */
  restore(before: string, left: string): Promise<'done' | 'changed' | 'failed'>
}

export type EditorHandle = {
  text(): string
  saved(text: string): void
  load(text: string): void
  /** What is typed and not saved is kept now, not in a moment. */
  keep(): void
  /** What was typed and not saved is let go: it is not kept when the editor goes. */
  drop(): void
  ask(): void
  focus(): void
}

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
  override get estimatedHeight() {
    return 0
  }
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

function linesOf(state: State): Asked {
  const { from, to } = state.selection.main
  const start = state.doc.lineAt(from)
  let end = state.doc.lineAt(to)
  if (to > from && to === end.from && end.number > start.number)
    end = state.doc.line(end.number - 1)
  return { from: start.from, to: end.to }
}

const setPressing = StateEffect.define<boolean>()
const pressing = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPressing)) return effect.value
    return value
  },
})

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
  const create = (view: EditorView) => {
    const dom = document.createElement('button')
    dom.className = 'cm-yl-hint'
    dom.type = 'button'
    dom.innerHTML = 'Edit <kbd>⌘K</kbd>'
    if (!/Mac|iP/.test(navigator.platform)) dom.innerHTML = 'Edit <kbd>Ctrl K</kbd>'
    dom.addEventListener('mousedown', (event) => {
      event.preventDefault()
      open(view)
    })
    return {
      dom,
      offset: { x: 0, y: 4 },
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
    const inOpen = box && range.from >= box.from && range.to <= box.to
    if (range.empty || state.field(pressing) || inOpen || state.readOnly) return []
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
    scrollbarColor: 'rgb(var(--yl-fg) / 14%) transparent',
  },
  '.cm-content': { padding: '2px 0 28px', caretColor: 'var(--nd-text)' },
  '.cm-line': { padding: '0 28px 0 2px' },
  '.cm-gutters': {
    backgroundColor: 'var(--nd-main-bg)',
    color: 'var(--yl-faint)',
    border: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px 0 16px', minWidth: '44px' },
  '.cm-activeLine': { backgroundColor: 'rgb(var(--yl-fg) / 2.5%)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--nd-text-2)' },
  '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
  '&:not(.cm-focused) .cm-activeLineGutter': { color: 'var(--yl-faint)' },
  '.cm-cursor, .cm-dropCursor': { borderLeft: '1.5px solid var(--nd-text)' },
  '.cm-selectionBackground': { backgroundColor: 'rgb(var(--yl-ink-17) / 8%)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'rgb(var(--yl-ink-17) / 11%)',
  },
  '.cm-selectionMatch': { backgroundColor: 'rgb(var(--yl-ink-17) / 6%)' },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'rgb(var(--yl-ink-17) / 8%)',
    outline: 'none',
  },
  '.cm-searchMatch': {
    backgroundColor: 'rgb(var(--yl-ink-17) / 8%)',
    outline: '1px solid rgb(var(--yl-ink-17) / 18%)',
    borderRadius: '2px',
  },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgb(var(--yl-ink-17) / 18%)' },
  '&.cm-editor .cm-line.cm-yl-asked': { backgroundColor: 'var(--yl-soft)' },
  '.cm-tooltip': { border: 'none', backgroundColor: 'transparent' },
  '.cm-panels': {
    backgroundColor: 'var(--nd-main-bg)',
    color: 'var(--nd-text)',
    fontFamily: 'var(--font-ui)',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--yl-menu-line)' },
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
    backgroundColor: 'var(--yl-soft)',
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
  '.cm-button:hover': { backgroundColor: 'var(--yl-soft)', color: 'var(--nd-text)' },
  '.cm-search [name=close]': {
    marginLeft: 'auto',
    padding: '0 6px',
    color: 'var(--nd-text-3)',
    fontSize: '16px',
  },
})

const colours = HighlightStyle.define([
  {
    tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword],
    color: 'var(--th-code-keyword, light-dark(#7a3eb1, #c49af0))',
  },
  {
    tag: [t.definitionKeyword, t.modifier, t.self],
    color: 'var(--th-code-keyword, light-dark(#7a3eb1, #c49af0))',
  },
  {
    tag: [t.string, t.special(t.string), t.character],
    color: 'var(--th-code-string, light-dark(#2c7a4b, #7fcf98))',
  },
  { tag: [t.regexp, t.escape], color: 'var(--th-code-escape, light-dark(#a1356b, #ec8fbf))' },
  {
    tag: [t.number, t.bool, t.null, t.atom, t.unit],
    color: 'var(--th-code-number, light-dark(#2257b8, #82aef5))',
  },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: 'var(--th-code-comment, light-dark(#9a9ca3, #6c6e76))',
  },
  {
    tag: [t.typeName, t.className, t.namespace],
    color: 'var(--th-code-type, light-dark(#0e6f7d, #6bc6d2))',
  },
  { tag: [t.tagName, t.angleBracket], color: 'var(--th-code-type, light-dark(#0e6f7d, #6bc6d2))' },
  { tag: [t.attributeName], color: 'var(--th-code-attribute, light-dark(#6347b5, #ad9bf2))' },
  { tag: [t.propertyName], color: 'var(--th-code-property, light-dark(#33415c, #b5c0d6))' },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName)],
    color: 'var(--th-code-function, light-dark(#1d1d1f, #ececee))',
  },
  {
    tag: [t.definition(t.variableName), t.definition(t.function(t.variableName))],
    color: 'var(--th-code-function, light-dark(#1d1d1f, #ececee))',
  },
  {
    tag: [t.operator, t.punctuation, t.separator, t.bracket],
    color: 'var(--th-code-punctuation, light-dark(#6b6e76, #9a9ca4))',
  },
  {
    tag: [t.meta, t.documentMeta, t.annotation],
    color: 'var(--th-code-punctuation, light-dark(#6b6e76, #9a9ca4))',
  },
  {
    tag: t.heading,
    fontWeight: '600',
    color: 'var(--th-code-function, light-dark(#1d1d1f, #ececee))',
  },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.emphasis, fontStyle: 'italic' },
  {
    tag: t.link,
    color: 'var(--th-code-number, light-dark(#2257b8, #82aef5))',
    textDecoration: 'underline',
  },
  { tag: t.url, color: 'var(--th-code-number, light-dark(#2257b8, #82aef5))' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.invalid, color: 'var(--th-error, light-dark(#c42b1c, #f0776c))' },
  { tag: [t.inserted], color: 'var(--th-added, light-dark(#2c7a4b, #7fcf98))' },
  { tag: [t.deleted], color: 'var(--th-removed, light-dark(#c42b1c, #f0776c))' },
])

export default function CodeEditor({
  ref,
  path,
  text,
  readOnly,
  encoding,
  autoFocus: autoFocusIn,
  onDirty,
  onSave,
  draft,
  onKeep,
  agent,
  place,
}: {
  ref: Ref<EditorHandle>
  path: string
  text: string
  readOnly: boolean
  /** What the file is written in, where that isn't UTF-8. */
  encoding?: FileView['encoding']
  autoFocus?: boolean
  onDirty: (dirty: boolean) => void
  onSave: () => void
  /** What was typed here before and not saved: shown over `text`, still to be saved. */
  draft?: string | undefined
  /** What is typed and not saved, every now and then and as the editor goes; null once it is
      saved or taken back. */
  onKeep?: (text: string | null) => void
  agent?: EditorAgent
  /** A line to show, as Go to line shows one (a file opened from a link in a chat). */
  place?: { line: number; col?: number } | undefined
}) {
  const autoFocus = autoFocusIn ?? false
  const box = useRef<HTMLDivElement>(null)
  const [indent] = useState(() => detectIndent(text))
  const [ending, setEnding] = useState<LineEnding>(() => endingsOf(text).usual)
  const [caret, setCaret] = useState<Caret>({ line: 1, col: 1, chars: 0, ranges: 1 })
  const [lineCount, setLineCount] = useState(() => text.split(/\r\n?|\n/).length)
  const [goto, setGoto] = useState<'open' | 'closing' | null>(null)
  const flashTimer = useRef(0)
  const view = useRef<EditorView | null>(null)
  const [wrap, setWrap] = useState(readWrap)
  const [finding, setFinding] = useState(false)
  const wrapping = useRef(new Compartment())
  const saved = useRef<Text | null>(null)
  const latest = useRef({ onDirty, onSave, onKeep, closeAsk: () => {}, openGoto: () => {} })
  const keepTimer = useRef(0)
  const kept = useRef(false)
  const dropped = useRef(false)

  const keep = () => {
    clearTimeout(keepTimer.current)
    keepTimer.current = 0
    const editor = view.current
    if (!editor || !saved.current || dropped.current) return
    const clean = editor.state.doc.eq(saved.current)
    if (clean && !kept.current) return
    kept.current = !clean
    latest.current.onKeep?.(clean ? null : fileText(editor.state))
  }
  const [askEl] = useState(() => {
    const el = document.createElement('div')
    el.className = 'cm-yl-ask'
    return el
  })
  const [lines, setLines] = useState<{ first: number; last: number; run: number } | null>(null)
  const runs = useRef(0)
  const afterFold = useRef<(() => void) | null>(null)
  const [closing, setClosing] = useState(false)
  const gliding = useRef<(() => void) | null>(null)
  const folding = useRef(false)

  const remeasure = (editor: EditorView) => {
    askEl.setAttribute('data-h', String(askEl.getBoundingClientRect().height))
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
    latest.current = { onDirty, onSave, onKeep, closeAsk, openGoto }
  })

  const openAsk = (editor: EditorView) => {
    const range = linesOf(editor.state)
    const head = editor.state.selection.main.head
    const show = () => editor.dispatch({ effects: setAsked.of(range), selection: { anchor: head } })
    const open = editor.state.field(asked)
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
          search({ top: true, createPanel: findPanel }),
          findBarLeaves,
          wrapping.current.of(wrap ? EditorView.lineWrapping : []),
          indentUnit.of(indent.tabs ? '\t' : ' '.repeat(indent.size)),
          EditorState.tabSize.of(indent.size),
          endings.init(() => endingsOf(text)),
          flash,
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          // A text that can't be typed in takes no focus by itself, and with that none of its keys:
          // Ctrl F searched the chat beside it.
          readOnly ? EditorView.contentAttributes.of({ tabindex: '0' }) : [],
          syntaxHighlighting(colours),
          look,
          language.of([]),
          asked,
          askDecorations(askEl),
          pressing,
          watchPressing,
          editHint(openAsk),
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
            if (update.docChanged && saved.current) {
              latest.current.onDirty(!update.state.doc.eq(saved.current))
              if (!keepTimer.current) keepTimer.current = window.setTimeout(keep, KEEP_MS)
            }
            if (update.docChanged) setLineCount(update.state.doc.lines)
            const usual = update.state.field(endings).usual
            if (usual !== update.startState.field(endings).usual) setEnding(usual)
            if (searchPanelOpen(update.state) !== searchPanelOpen(update.startState))
              setFinding(searchPanelOpen(update.state))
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
    saved.current = editor.state.doc
    if (draft !== undefined && !readOnly) {
      kept.current = true
      changeText(editor, draft)
    }
    window.addEventListener('pagehide', keep)
    if (autoFocus) editor.focus()
    const name = baseName(path)
    const found = LanguageDescription.matchFilename(languages, name)
    let alive = true
    if (found)
      void found.load().then((support) => {
        if (alive) editor.dispatch({ effects: language.reconfigure(support) })
      })
    const gutters = editor.dom.querySelector<HTMLElement>('.cm-gutters')
    const watch = new ResizeObserver(() => {
      const left = gutters?.offsetWidth ?? 0
      editor.dom.style.setProperty('--yl-ask-left', `${left}px`)
      editor.dom.style.setProperty('--yl-ask-w', `${editor.scrollDOM.clientWidth - left}px`)
      remeasure(editor)
    })
    watch.observe(askEl)
    watch.observe(editor.scrollDOM)
    if (gutters) watch.observe(gutters)
    return () => {
      alive = false
      clearTimeout(flashTimer.current)
      gliding.current?.()
      watch.disconnect()
      window.removeEventListener('pagehide', keep)
      if (keepTimer.current) keep()
      editor.destroy()
      view.current = null
    }
  }, [])

  useEffect(() => {
    if (place) goToLine(place.line, place.col ?? 1)
  }, [place])

  const toggleWrap = () => {
    const next = !wrap
    setWrap(next)
    try {
      localStorage.setItem(WRAP_KEY, next ? '1' : '0')
    } catch {
      // A private window keeps it for this file only.
    }
    view.current?.dispatch({
      effects: wrapping.current.reconfigure(next ? EditorView.lineWrapping : []),
    })
  }

  const toggleFind = () => {
    const editor = view.current
    if (!editor) return
    if (searchPanelOpen(editor.state)) closeSearchPanel(editor)
    else openSearchPanel(editor)
  }

  useImperativeHandle(ref, () => ({
    text: () => (view.current ? fileText(view.current.state) : ''),
    saved(now) {
      const editor = view.current
      if (!editor) return
      const doc = editor.state.doc
      saved.current = fileText(editor.state) === now ? doc : Text.of(now.split(/\r\n?|\n/))
      latest.current.onDirty(!doc.eq(saved.current))
      keep()
    },
    load(now) {
      const editor = view.current
      if (!editor) return
      changeText(editor, now)
      saved.current = editor.state.doc
      latest.current.onDirty(false)
      keep()
    },
    keep,
    drop() {
      dropped.current = true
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
            text={() => (view.current ? fileText(view.current.state) : '')}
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
          Ln {caret.line.toLocaleString('en-US')}, Col {caret.col}
          <Tip label="Go to line" keys={GOTO_KEYS} above />
        </button>
        {caret.ranges > 1 ? (
          <span className="yl-status__text">{caret.ranges} selections</span>
        ) : (
          caret.chars > 0 && (
            <span className="yl-status__text">
              ({caret.chars.toLocaleString('en-US')} selected)
            </span>
          )
        )}
        <span className="yl-status__gap" />
        <button className="yl-status__item" aria-pressed={finding} onClick={toggleFind}>
          Find
          <Tip label="Find in this file" keys={FIND_KEYS} above />
        </button>
        <button className="yl-status__item" aria-pressed={wrap} onClick={toggleWrap}>
          Wrap
          <Tip label={wrap ? 'Long lines wrap' : 'Long lines scroll sideways'} above />
        </button>
        <span className="yl-status__text">
          {indent.tabs ? `Tab size: ${indent.size}` : `Spaces: ${indent.size}`}
        </span>
        <span className="yl-status__text">{language}</span>
        <span className="yl-status__text">{ENDING_WORD[ending]}</span>
        {encoding && <span className="yl-status__text">{ENCODING_WORD[encoding]}</span>}
        {readOnly && <span className="yl-status__text">Read only</span>}
      </div>
    </>
  )
}

/** Turns the document into another text of the file, by the part that differs. */
function changeText(editor: EditorView, now: string) {
  if (fileText(editor.state) === now) return
  const was = editor.state.doc.toString()
  const next = plainBreaks(now)
  let head = 0
  const most = Math.min(was.length, next.length)
  while (head < most && was[head] === next[head]) head++
  let tail = 0
  while (tail < most - head && was[was.length - 1 - tail] === next[next.length - 1 - tail]) tail++
  editor.dispatch({
    changes: { from: head, to: was.length - tail, insert: next.slice(head, next.length - tail) },
    effects: setEndings.of(endingsOf(now)),
  })
}

const CHANGE_FLASH_MS = 1800

function lightChange(editor: EditorView, before: string, after: string) {
  const a = plainBreaks(before).split('\n')
  const b = plainBreaks(after).split('\n')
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

function promptOf(file: string, where: string, said: string, lines: string) {
  const shown = lines.split('\n').slice(0, 80).join('\n')
  return [
    // The server knows this line by its end: a file's name asks for no agent.
    `In ${file}, ${where}${EDITOR_PLACE_END}`,
    fenced(shown),
    '',
    said,
    '',
    "Make this change in that file, around those lines. Don't change other files, don't run commands and don't ask questions. Then say in one short sentence what you changed.",
  ].join('\n')
}

type Ask = {
  text: string
  before: string
  /** The file as the agent left it. */
  after?: string
  state: 'working' | 'done' | 'same' | 'kept' | 'undone' | 'failed'
  reply?: string
  error?: string
}

/** The card an ask to an agent is written in, over the lines it is about. (Exported for the
    tests.) */
export function AskBox({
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
  text: () => string
  dirty: () => boolean
  onChanged: (before: string, after: string) => void
  closing: boolean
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
  const drawn = useRef(0)
  const target = useRef(0)
  const asked = useRef(0)
  const morphing = useRef<(() => void) | null>(null)
  const finished = useRef(0)
  // The ask that went last, to put back should it not be sent.
  const sent = useRef<Ask | null>(null)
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

  // An ask that wasn't sent never gets a turn, and would work on forever: it goes, its words
  // are in the field again and why is said under the asks before it.
  useEffect(() => {
    if (!chat) return
    const take = () => {
      const back = [...takeAll(`inline:${chat}`), ...takeAll(chat)].at(-1)
      const ask = sent.current
      if (!back || !ask) return
      sent.current = null
      // Its prompt was kept as a draft of a box this chat hasn't got.
      keepDraft(chat, '')
      setAsks((all) => all.filter((one) => one !== ask))
      setDraft((typed) => typed || ask.text)
      setProblem(back.why)
      if (back.item)
        whenTaken(back.item, () => {
          setAsks((all) => [...all, ask])
          setDraft((typed) => (typed === ask.text ? '' : typed))
          setProblem('')
        })
      // It was never started: the next ask starts another.
      if (back.gone) setChat(null)
    }
    take()
    return onHandedBack(take)
  }, [chat])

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
      if (after.text === ask.before) return settle({ state: 'same', reply })
      if (after.shown) onChanged(ask.before, after.text)
      settle({ state: 'done', reply, after: after.text })
    })
  })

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
    const now = plainBreaks(before)
      .split('\n')
      .slice(lines.first - 1, lines.last)
      .join('\n')
    const words = promptOf(file, where, said, now)
    if (!chat || !setup.current) setup.current = editSetup()
    const id = chat
      ? sendMessage(chat, [{ text: words }], setup.current)
      : sendMessage(null, [{ text: words }], setup.current, agent.root, undefined, 'inline')
    setChat(id)
    const ask: Ask = { text: said, before, state: 'working' }
    sent.current = ask
    setAsks((all) => [
      ...all.map((one) => (one.state === 'done' ? { ...one, state: 'kept' as const } : one)),
      ask,
    ])
    setDraft('')
  }

  const undo = async (at: number) => {
    const ask = asks[at]
    if (!ask || !agent) return
    const put = await agent.restore(ask.before, ask.after ?? '')
    if (put === 'changed') return setProblem('The file was changed since, so it stays as it is.')
    setAsks((all) =>
      all.map((one, i) =>
        i === at
          ? {
              ...one,
              state: put === 'done' ? 'undone' : 'failed',
              ...(put === 'done' ? {} : { error: 'Couldn’t put it back.' }),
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
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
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
                        <>
                          <AskedStep step={asking} />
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
                        </>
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

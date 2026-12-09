/**
 * The surfaces drawn from script rather than CSS, following the theme: the terminal (xterm
 * paints a canvas from a colour object) and the Files editor (CodeMirror's look and syntax
 * colours are extensions). In light each gets exactly what its component passes in, so light
 * is drawn as before; in dark it gets the dark counterpart from `dark` below.
 *
 * The dark counterparts below are A PROPOSAL FOR LUNERI, derived from the light ones by the
 * rules in public/theme-dark.css's header (ink keeps its contrast against the dark card; veils
 * turn white; surfaces step up from the card), not chosen one by one.
 */
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import type { ITheme } from '@xterm/xterm'
import { currentTheme, onThemeChange, type Theme } from './theme'

/** What dark draws instead of the light look. Unset: the light look. For the editor, `colours`
    replaces the syntax colours and `look` is added after the component's own look (colours
    only), so its layout stays the component's. */
export const dark: { terminal?: ITheme; colours?: HighlightStyle; look?: Extension } = {}

/** The terminal on the dark card. Colours keep their contrast; the neutral slots keep their
    order from dark to light (black dimmest, bright white the text). */
dark.terminal = {
  background: '#19191b',
  foreground: '#f6f8fa',
  cursor: '#f6f8fa',
  cursorAccent: '#19191b',
  black: '#5d5f65',
  red: '#de5f50',
  green: '#348f52',
  yellow: '#ad7c22',
  blue: '#5890f5',
  magenta: '#b876e9',
  cyan: '#369299',
  white: '#b5b6bb',
  brightBlack: '#8d8d90',
  brightRed: '#ec7869',
  brightGreen: '#4f9c6a',
  brightYellow: '#c79a3d',
  brightBlue: '#67a0ff',
  brightMagenta: '#c98ff5',
  brightCyan: '#4ea1af',
  brightWhite: '#f6f8fa',
}

/** The Files editor's syntax colours: the light ones (panel/CodeEditor.tsx) at the same
    contrast on the dark card. */
dark.colours = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: '#bf85fd' },
  { tag: [t.definitionKeyword, t.modifier, t.self], color: '#bf85fd' },
  { tag: [t.string, t.special(t.string), t.character], color: '#4f9c6a' },
  { tag: [t.regexp, t.escape], color: '#ea78ab' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: '#67a0ff' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#5d5f65' },
  { tag: [t.typeName, t.className, t.namespace], color: '#4ea1af' },
  { tag: [t.tagName, t.angleBracket], color: '#4ea1af' },
  { tag: [t.attributeName], color: '#a791ff' },
  { tag: [t.propertyName], color: '#b5c7e7' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#f9fbfd' },
  {
    tag: [t.definition(t.variableName), t.definition(t.function(t.variableName))],
    color: '#f9fbfd',
  },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: '#878b93' },
  { tag: [t.meta, t.documentMeta, t.annotation], color: '#878b93' },
  { tag: t.heading, fontWeight: '600', color: '#f9fbfd' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.link, color: '#67a0ff', textDecoration: 'underline' },
  { tag: t.url, color: '#67a0ff' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.invalid, color: '#f9604c' },
  { tag: [t.inserted], color: '#4f9c6a' },
  { tag: [t.deleted], color: '#f9604c' },
])

/** The editor look's literal colours, by the same rules (its other colours are tokens). */
dark.look = EditorView.theme(
  {
    '.cm-scroller': { scrollbarColor: 'rgb(255 255 255 / 14%) transparent' },
    '.cm-gutters': { color: '#4d4e50' },
    '&:not(.cm-focused) .cm-activeLineGutter': { color: '#4d4e50' },
    '.cm-activeLine': { backgroundColor: 'rgb(255 255 255 / 2.5%)' },
    '.cm-selectionBackground': { backgroundColor: 'rgb(255 255 255 / 8%)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
      backgroundColor: 'rgb(255 255 255 / 11%)',
    },
    '.cm-selectionMatch': { backgroundColor: 'rgb(255 255 255 / 6%)' },
    '&.cm-focused .cm-matchingBracket': { backgroundColor: 'rgb(255 255 255 / 8%)' },
    '.cm-searchMatch': { backgroundColor: 'rgb(255 255 255 / 8%)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgb(255 255 255 / 18%)' },
    '&.cm-editor .cm-line.cm-yl-asked': { backgroundColor: '#202123' },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid #262729' },
    '.cm-textfield': { backgroundColor: '#202123' },
    '.cm-button:hover': { backgroundColor: '#202123' },
  },
  { dark: true },
)

/** The terminal's colours for a theme. */
export function terminalTheme(light: ITheme, theme: Theme = currentTheme()): ITheme {
  return theme === 'dark' && dark.terminal ? dark.terminal : light
}

/** Keeps a terminal's colours with the theme; returns how to stop. */
export function followTerminal(term: { options: { theme?: ITheme } }, light: ITheme) {
  return onThemeChange(() => {
    const next = terminalTheme(light)
    if (term.options.theme !== next) term.options.theme = next
  })
}

/** The editor's syntax colours and look for a theme. */
export function editorLook(
  colours: HighlightStyle,
  look: Extension,
  theme: Theme = currentTheme(),
): Extension {
  if (theme !== 'dark' || (!dark.colours && !dark.look)) return [syntaxHighlighting(colours), look]
  return [syntaxHighlighting(dark.colours ?? colours), look, dark.look ?? []]
}

/** An editor's syntax colours and look as one swappable extension: `extension` goes where
    the two went, and `follow(view)` keeps it with the theme (returns how to stop). */
export function themedEditor(colours: HighlightStyle, look: Extension) {
  const slot = new Compartment()
  let theme = currentTheme()
  let shown = editorLook(colours, look, theme)
  return {
    extension: slot.of(shown),
    follow(view: EditorView) {
      return onThemeChange(() => {
        if (currentTheme() === theme) return
        theme = currentTheme()
        shown = editorLook(colours, look, theme)
        view.dispatch({ effects: slot.reconfigure(shown) })
      })
    },
  }
}

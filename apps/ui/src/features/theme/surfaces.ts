/**
 * The surfaces drawn from script rather than CSS, following the theme: the terminal (xterm
 * paints a canvas from a colour object) and the Files editor (CodeMirror's look and syntax
 * colours are extensions). In light each gets exactly what its component passes in, so light
 * is drawn as before; in dark it gets the dark counterpart from `dark` below.
 *
 * The dark counterparts are the designer's to choose; until then (this plumbing alone) dark
 * gives the light ones too.
 */
import { syntaxHighlighting, type HighlightStyle } from '@codemirror/language'
import { Compartment, type Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { ITheme } from '@xterm/xterm'
import { currentTheme, onThemeChange, type Theme } from './theme'

/** What dark draws instead of the light look. Unset: the light look. For the editor, `colours`
    replaces the syntax colours and `look` is added after the component's own look (colours
    only), so its layout stays the component's. */
export const dark: { terminal?: ITheme; colours?: HighlightStyle; look?: Extension } = {}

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

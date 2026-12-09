/**
 * The surfaces drawn from script rather than CSS, following the theme: the terminal (xterm
 * paints a canvas from a colour object) and the Files editor (CodeMirror's look and syntax
 * colours are extensions). In light each gets exactly what its component passes in, so light
 * is drawn as before; in dark it gets the dark counterpart from `dark` below.
 *
 * The dark counterparts are the designer's to choose; until then (this plumbing alone) dark
 * gives the light ones too.
 */
import { Compartment, type Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { ITheme } from '@xterm/xterm'
import { currentTheme, onThemeChange, type Theme } from './theme'

/** What dark draws instead of the light look. Unset: the light look. */
export const dark: { terminal?: ITheme; editor?: Extension } = {}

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

/** The editor's look and colours for a theme. */
export function editorLook(light: Extension, theme: Theme = currentTheme()): Extension {
  return theme === 'dark' && dark.editor ? dark.editor : light
}

/** An editor's look as one swappable extension: `extension` goes where the look went, and
    `follow(view)` keeps it with the theme (returns how to stop). */
export function themedEditor(light: Extension) {
  const slot = new Compartment()
  let shown = editorLook(light)
  return {
    extension: slot.of(shown),
    follow(view: EditorView) {
      return onThemeChange(() => {
        const next = editorLook(light)
        if (next === shown) return
        shown = next
        view.dispatch({ effects: slot.reconfigure(next) })
      })
    },
  }
}

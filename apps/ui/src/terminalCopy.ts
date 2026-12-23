/**
 * Copying out of a terminal on Windows and Linux, as their own terminals do it: Ctrl+C copies
 * what is selected and stops the program when nothing is, Ctrl+Shift+C copies, and a right
 * click offers Copy and Paste. Pasting by key needs nothing here (Ctrl+Shift+V is the window's
 * own). A Mac copies with ⌘C, and Ctrl+C always stops the program there.
 */
import type { Terminal } from '@xterm/xterm'
import { copyText } from './clipboard'

type Selection = Pick<Terminal, 'hasSelection' | 'getSelection' | 'clearSelection'>

const mac = () => (window.yolren?.platform ?? navigator.userAgent).match(/darwin|Mac/) !== null

/** Whether a key copied; the shell must not see it then. */
export function copiesByKey(term: Selection, e: KeyboardEvent): boolean {
  if (mac() || e.key.toLowerCase() !== 'c' || !e.ctrlKey || e.altKey || e.metaKey) return false
  const selected = term.hasSelection()
  if (!selected && !e.shiftKey) return false
  if (e.type !== 'keydown') return true
  e.preventDefault()
  if (selected) {
    void copyText(term.getSelection()).catch(() => {})
    // The next Ctrl+C stops the program again.
    term.clearSelection()
  }
  return true
}

/** Offers Copy and Paste on a right click; answers how to stop. A browser has a menu itself. */
export function terminalMenu(term: Selection, container: HTMLElement): () => void {
  const show = (e: MouseEvent) => {
    if (mac() || !window.yolren) return
    e.preventDefault()
    window.yolren.terminalMenu(term.hasSelection())
  }
  container.addEventListener('contextmenu', show)
  return () => container.removeEventListener('contextmenu', show)
}

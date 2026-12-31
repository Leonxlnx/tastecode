/**
 * The font code is set in (Settings › Appearance › Code font), in chats, files and changes. One the
 * person chose goes over the theme's; nothing chosen is the theme's, or the app's own. Kept in
 * localStorage like the interface's other settings.
 */
import { useSyncExternalStore } from 'react'
import { fontStack } from '@harness/themes'

const KEY = 'yolren.code.font'
/** As the font is asked for in CSS (fontStack drops anything else). */
const NAME = /^[\p{L}\p{N} ._+&-]{1,60}$/u

const read = (): string => {
  try {
    const kept = localStorage.getItem(KEY) ?? ''
    return NAME.test(kept) ? kept : ''
  } catch {
    return ''
  }
}

let font = read()
const listeners = new Set<() => void>()

/** On the page's root itself, so it stands over a theme's sheet and nothing is drawn by React. */
function show(next: string) {
  font = next
  const { style } = document.documentElement
  for (const token of ['--font-mono', '--th-code-font'])
    if (next) style.setProperty(token, fontStack('code', next))
    else style.removeProperty(token)
  for (const listener of listeners) listener()
}
if (font) show(font)

/** '' goes back to the theme's. */
export function setCodeFont(next: string) {
  if (next === font || (next && !NAME.test(next))) return
  try {
    if (next) localStorage.setItem(KEY, next)
    else localStorage.removeItem(KEY)
  } catch {
    // Not kept: it holds for this window.
  }
  show(next)
}

// Changed in another window of the app.
addEventListener('storage', (e) => {
  if ((e.key === null || e.key === KEY) && read() !== font) show(read())
})

export const codeFont = () => font
export const useCodeFont = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, codeFont)

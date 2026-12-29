import { useEffect, useRef, type RefObject } from 'react'

/**
 * An open menu closes once a shortcut did something elsewhere in the window: Settings, a new tab
 * or the sidebar came under a sheet that belonged to what was there before. Listening on the
 * window, last in line, it hears only the presses somebody took (`defaultPrevented`), and none
 * the menu itself used, which stop at the menu. A key that did nothing leaves the menu open.
 *
 * The focus goes back to the menu's button, unless what the shortcut opened has taken it by the
 * next frame.
 */
export function useShortcutCloses(
  open: boolean,
  sheet: RefObject<HTMLElement | null>,
  anchor: RefObject<HTMLElement | null>,
  close: () => void,
) {
  const now = useRef({ sheet, anchor, close })
  useEffect(() => {
    now.current = { sheet, anchor, close }
  })
  useEffect(() => {
    if (!open) return
    const since = performance.now()
    const onKey = (e: KeyboardEvent) => {
      if (!e.defaultPrevented || !(e.metaKey || e.ctrlKey)) return
      // The press that opened the menu (Ctrl+Enter on /model) is still on its way up here.
      if (e.timeStamp < since) return
      const { sheet, anchor, close } = now.current
      close()
      requestAnimationFrame(() => {
        if (sheet.current?.contains(document.activeElement)) {
          anchor.current?.focus({ preventScroll: true })
        }
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
}

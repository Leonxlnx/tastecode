/** What takes the focus as it is pressed. */
const FOCUSABLE =
  'button, a[href], input, textarea, select, summary, [tabindex], [contenteditable=""], [contenteditable="true"]'

/**
 * While a change of the whole window is shown (a view transition), the browser finds nothing under
 * the pointer: a press goes to the page as a whole and does nothing. So a press ends the change, the
 * page is as it will be, and the click goes on to what the person pressed.
 */
export function pressThrough(transition: Pick<ViewTransition, 'finished' | 'skipTransition'>) {
  const root = document.documentElement
  const pressed = (down: PointerEvent) => {
    if (down.target !== root) return
    transition.skipTransition()
    const clicked = (click: MouseEvent) => {
      if (click.target !== root) return
      const from = document.elementFromPoint(down.clientX, down.clientY)
      const to = document.elementFromPoint(click.clientX, click.clientY)
      // Let go of over something else: a click goes to what holds both, as in the browser.
      let target = to
      while (target && !target.contains(from)) target = target.parentElement
      if (!target || target === root) return
      click.stopPropagation()
      target.closest<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true })
      target.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: click.clientX,
          clientY: click.clientY,
          screenX: click.screenX,
          screenY: click.screenY,
          detail: click.detail,
          button: click.button,
          ctrlKey: click.ctrlKey,
          shiftKey: click.shiftKey,
          altKey: click.altKey,
          metaKey: click.metaKey,
        }),
      )
    }
    addEventListener('click', clicked, { capture: true, once: true })
    // The next press has a click of its own.
    addEventListener('pointerdown', () => removeEventListener('click', clicked, true), {
      capture: true,
      once: true,
    })
  }
  addEventListener('pointerdown', pressed, true)
  const over = () => removeEventListener('pointerdown', pressed, true)
  void transition.finished.then(over, over)
}

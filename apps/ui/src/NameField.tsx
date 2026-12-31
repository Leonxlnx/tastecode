import { useRef } from 'react'
import { cleanName } from './names'

/** How long after it came a further click is still the double click that opened it. */
const OPENED_MS = 500

/**
 * A name changed in place: a chat's or a project's in the sidebar, a chat's on its tab and at its
 * top. Enter, or going elsewhere, keeps what is written; Escape, nothing written and the name it
 * had already change nothing (`onEnd` gets null). It says once that it is over: the field that
 * goes takes the focus with it, which would be a second time.
 */
export function NameField({
  className,
  label,
  name,
  onEnd,
}: {
  className: string
  label: string
  name: string
  /** `keys`: by Enter or Escape, so the focus goes back to what was named. `scrolled`: how far a
      long name stood scrolled in the field. */
  onEnd: (name: string | null, by: { keys: boolean; scrolled: number }) => void
}) {
  const over = useRef(false)
  // As it was when it was opened: a name an agent finds meanwhile isn't undone by a field that
  // nobody wrote in.
  const was = useRef(name)
  const opened = useRef(0)
  const end = (field: HTMLInputElement, keeps: boolean, keys: boolean) => {
    if (over.current) return
    over.current = true
    const next = cleanName(field.value)
    onEnd(keeps && next && next !== cleanName(was.current) ? next : null, {
      keys,
      scrolled: field.scrollLeft,
    })
  }
  return (
    <input
      className={className}
      aria-label={label}
      defaultValue={name}
      spellCheck={false}
      autoComplete="off"
      ref={(field) => {
        if (!field || opened.current) return
        opened.current = performance.now()
        field.focus({ preventScroll: true })
        field.select()
      }}
      // What it lies on is dragged, opened or folded by a press; in the field it is only a press.
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.detail > 1 && performance.now() - opened.current < OPENED_MS) e.preventDefault()
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        // An input method's Enter takes the word it shows.
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault()
          end(e.currentTarget, e.key === 'Enter', true)
        }
      }}
      onBlur={(e) => end(e.currentTarget, true, false)}
    />
  )
}

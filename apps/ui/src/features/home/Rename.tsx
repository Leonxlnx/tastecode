import { useRef, type CSSProperties } from 'react'
import { RENAME_HINT } from './words'

/** A chat's name, changed where it stands: a field as wide as the chat box, and what its keys do. */
export function Rename({
  title,
  style,
  type,
  meta,
  typed,
  onDone,
}: {
  title: string
  /** Where it stands and how large it is. */
  style?: CSSProperties
  /** The title's own letters, and the size of the small print. */
  type?: CSSProperties
  meta?: number
  /** Keeps what the field says, for the page: the field may go before it can say so. */
  typed: { current: string | null }
  /** `byKey`: Enter or Escape ended it. Else the focus has gone where the person put it. */
  onDone: (title: string | null, byKey: boolean) => void
}) {
  const done = useRef(false)
  const end = (value: string | null, byKey: boolean) => {
    // Once: Enter and Escape take the field's focus with them too.
    if (done.current) return
    done.current = true
    const name = value?.trim()
    onDone(name && name !== title ? name : null, byKey)
  }
  return (
    <div className="f-home__naming" style={style}>
      <input
        ref={(field) => {
          if (!field || document.activeElement === field) return
          field.focus({ preventScroll: true })
          field.select()
        }}
        className="f-home__rename"
        aria-label="Chat name"
        defaultValue={title}
        spellCheck={false}
        style={type}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
          // The chat's button has the focus next, and would take the same key for a click.
          e.preventDefault()
          end(e.key === 'Enter' ? e.currentTarget.value : null, true)
        }}
        onChange={(e) => {
          typed.current = e.currentTarget.value
        }}
        onBlur={(e) => end(e.currentTarget.value, false)}
      />
      <span className="f-home__keys" style={meta ? { fontSize: meta } : undefined} aria-hidden>
        {RENAME_HINT}
      </span>
    </div>
  )
}

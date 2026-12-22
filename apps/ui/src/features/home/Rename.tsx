import { useRef, type CSSProperties } from 'react'

/** A chat's name, changed where it stands. */
export function Rename({
  title,
  style,
  onDone,
}: {
  title: string
  style?: CSSProperties
  onDone: (title: string | null) => void
}) {
  const done = useRef(false)
  const end = (value: string | null) => {
    // Once: Enter and Escape take the field's focus with them too.
    if (done.current) return
    done.current = true
    const name = value?.trim()
    onDone(name && name !== title ? name : null)
  }
  return (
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
      style={style}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') end(e.currentTarget.value)
        else if (e.key === 'Escape') end(null)
      }}
      onBlur={(e) => end(e.currentTarget.value)}
    />
  )
}

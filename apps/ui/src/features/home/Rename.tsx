import { useRef, type CSSProperties } from 'react'

/** A chat's name, changed where it stands. */
export function Rename({
  title,
  style,
  onDone,
}: {
  title: string
  style?: CSSProperties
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
        if (e.key === 'Enter') end(e.currentTarget.value, true)
        else if (e.key === 'Escape') end(null, true)
      }}
      onBlur={(e) => end(e.currentTarget.value, false)}
    />
  )
}

import { useLayoutEffect, useRef, type ReactNode } from 'react'

/**
 * What can be done with a row (`at="acts"`), or the question in its place ("Remove …?"). The new
 * buttons fade in where the old ones were, and the focus that went with the button pressed goes
 * on in them: to a question's first answer, the one that changes nothing, and back to the last
 * button, which asked. Give both from the same place, without keys of their own.
 */
export function Acts({
  at,
  className,
  children,
}: {
  at: 'acts' | 'asks' | 'again'
  className?: string
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const was = useRef(at)
  useLayoutEffect(() => {
    if (was.current === at) return
    was.current = at
    const held = document.activeElement
    if (held && held !== document.body && held.isConnected) return
    const buttons = [...(box.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
    ;(at === 'acts' ? buttons.at(-1) : buttons[0])?.focus({ preventScroll: true })
  }, [at])
  return (
    <div
      key={at}
      ref={box}
      className={className ? `yl-set__ask yl-arrive ${className}` : 'yl-set__ask yl-arrive'}
    >
      {children}
    </div>
  )
}

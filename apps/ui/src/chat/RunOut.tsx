import { useLayoutEffect, useRef, useState } from 'react'

/** How near its end (in px) the box still counts as being there. */
const NEAR = 24

/**
 * What a command printed. Its end says how it went, so the box opens there and follows it while
 * more comes. Scrolled up in it, the text stands still until you are back at the end: of a long
 * output only the end is kept, and what you read would move away from under you.
 */
export function RunOut({ output, cut }: { output: string; cut: boolean }) {
  const box = useRef<HTMLPreElement>(null)
  const [read, setRead] = useState<{ output: string; cut: boolean } | null>(null)
  const shown = read ?? { output, cut }
  useLayoutEffect(() => {
    if (!read && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [read, output])
  return (
    <pre
      ref={box}
      className="yl-tl__out"
      onScroll={(e) => {
        const el = e.currentTarget
        const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop < NEAR
        if (atEnd) setRead(null)
        else if (!read) setRead({ output, cut })
      }}
    >
      {shown.cut && <span className="yl-tl__cut">Earlier output is hidden{'\n'}</span>}
      {shown.output}
    </pre>
  )
}

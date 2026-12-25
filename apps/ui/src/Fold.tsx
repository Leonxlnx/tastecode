import { useState, type ReactNode } from 'react'
import { useLinger } from './linger'

/** The accordion's length (desktop.css, .yl-acc). */
const FOLD_MS = 220

function Room({ gone, still, children }: { gone: boolean; still: boolean; children: ReactNode }) {
  return (
    <div
      className="yl-acc yl-room"
      data-open={gone ? undefined : ''}
      data-still={still || undefined}
      inert={gone}
    >
      <div className="yl-acc__inner">{children}</div>
    </div>
  )
}

/**
 * Something that comes and goes among other things (an error under a form, a form, a row): its
 * room opens and closes instead of everything under it jumping. Give it what is there now, or
 * nothing: `<Fold>{error && <p>{error}</p>}</Fold>`. With nothing there it draws nothing. What is
 * there as the place itself comes up is simply there.
 */
export function Fold({ children }: { children?: ReactNode }) {
  const there = children !== null && children !== undefined && children !== false && children !== ''
  const [one] = useLinger(there ? [children] : [], () => 'in', FOLD_MS)
  const [still, setStill] = useState(there)
  if (!one) {
    if (still) setStill(false)
    return null
  }
  return (
    <Room gone={one.gone} still={still}>
      {one.item}
    </Room>
  )
}

/**
 * The rows of a list, each in a room of its own: a new one opens its place, and one that is
 * removed closes it. `items` are kept values (linger.ts).
 */
export function FoldEach<T>({
  items,
  keyOf,
  children,
}: {
  items: readonly T[]
  keyOf: (item: T) => string
  children: (item: T) => ReactNode
}) {
  const [first] = useState(() => new Set(items.map(keyOf)))
  return useLinger(items, keyOf, FOLD_MS).map(({ key, item, gone }) => (
    <Room key={key} gone={gone} still={first.has(key)}>
      {children(item)}
    </Room>
  ))
}

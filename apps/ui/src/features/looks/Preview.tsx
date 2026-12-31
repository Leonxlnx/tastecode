/**
 * The top of Settings › Appearance: the app in small with all that is chosen, and beside it the three
 * looks as pictures to press. The one in front shows the page that was changed last: another
 * headline brings New chat up, another size of text a chat; a press on it turns to the other.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { MAC, WINDOWS } from '../../system'
import { setThemeChoice, useThemeChoice, type Look, type ThemeChoice } from '../../theme'
import { useShownLook } from '../themes'
import { Mini, ratioOf, useWindowShape, type MiniPage } from './Mini'

const SYSTEM = MAC ? 'Same as your Mac' : WINDOWS ? 'Same as Windows' : 'Same as your system'
const LOOKS: { id: ThemeChoice; label: string; about: string }[] = [
  { id: 'system', label: 'System', about: SYSTEM },
  { id: 'light', label: 'Light', about: 'Light' },
  { id: 'dark', label: 'Dark', about: 'Dark' },
]

/** How wide the place for a small window is; 0 until it is on the page. */
function useWidth() {
  const box = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = box.current
    if (!element) return
    const see = () => setWidth(element.clientWidth)
    see()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(see)
    watch.observe(element)
    return () => watch.disconnect()
  }, [])
  return [box, width] as const
}

function LookPicture({ of, page }: { of: ThemeChoice; page: MiniPage }) {
  const [box, width] = useWidth()
  const shape = useWindowShape()
  const looks: Look[] = of === 'system' ? ['light', 'dark'] : [of]
  return (
    <span
      ref={box}
      className="f-looks__pic"
      data-both={looks.length > 1 || undefined}
      style={{ aspectRatio: 1 / ratioOf(shape) }}
    >
      {width > 0 && looks.map((look) => <Mini key={look} look={look} page={page} width={width} />)}
    </span>
  )
}

export function Preview({ page, onPage }: { page: MiniPage; onPage: (page: MiniPage) => void }) {
  const [box, width] = useWidth()
  const shape = useWindowShape()
  const look = useShownLook()
  const choice = useThemeChoice()
  const other = page === 'home' ? 'chat' : 'home'
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const at = LOOKS.findIndex((one) => one.id === choice)
    const next = (at + step + LOOKS.length) % LOOKS.length
    setThemeChoice(LOOKS[next]!.id)
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
  }
  return (
    <div className="f-looks">
      <button
        type="button"
        className="f-looks__big"
        aria-label={other === 'home' ? 'Preview New chat' : 'Preview a chat'}
        onClick={() => onPage(other)}
      >
        <span ref={box} className="f-looks__pic" style={{ aspectRatio: 1 / ratioOf(shape) }}>
          {width > 0 && <Mini look={look} page={page} width={width} />}
        </span>
      </button>
      <div
        className="f-looks__all"
        role="radiogroup"
        aria-label="Light or dark"
        onKeyDown={onKeyDown}
      >
        {LOOKS.map((one) => (
          <button
            key={one.id}
            type="button"
            role="radio"
            className="f-looks__one"
            aria-checked={choice === one.id}
            aria-label={one.about}
            title={one.id === 'system' ? one.about : undefined}
            tabIndex={choice === one.id ? 0 : -1}
            onClick={() => setThemeChoice(one.id)}
          >
            <LookPicture of={one.id} page={page} />
            <span className="f-looks__name">{one.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

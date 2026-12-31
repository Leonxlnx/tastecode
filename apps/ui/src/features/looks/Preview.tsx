/**
 * The top of Settings › Appearance: the app in small with all that is chosen, and beside it light and
 * dark as pictures to press. It stays in sight while the page is scrolled, so that whatever is changed
 * under it is seen in it; the page it shows is the one that was changed last, or the one asked for.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { MAC, WINDOWS } from '../../system'
import { setThemeChoice, useThemeChoice, type Look, type ThemeChoice } from '../../theme'
import { Choose } from '../../settings/parts'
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

const PAGES: { id: MiniPage; label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'home', label: 'New chat' },
]

export function Preview({ page, onPage }: { page: MiniPage; onPage: (page: MiniPage) => void }) {
  const [box, width] = useWidth()
  const shape = useWindowShape()
  const look = useShownLook()
  const choice = useThemeChoice()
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
      <span
        ref={box}
        className="f-looks__pic"
        role="img"
        aria-label={page === 'home' ? 'New chat as it looks now' : 'A chat as it looks now'}
        style={{ aspectRatio: 1 / ratioOf(shape) }}
      >
        {width > 0 && <Mini look={look} page={page} width={width} />}
      </span>
      <div className="f-looks__side">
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
        <Choose<MiniPage>
          label="What the preview shows"
          value={page}
          options={PAGES}
          onChange={onPage}
        />
      </div>
    </div>
  )
}

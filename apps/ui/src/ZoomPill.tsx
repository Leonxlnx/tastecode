/**
 * Zoom's pill (zoom.ts): as the window zooms, a small sheet comes in centred under the top
 * row, built as the menus are (their sheet, entrance and exit), with − the level + and
 * Reset. The level rolls the way it went (SwapText). It goes a moment after the last
 * change, unless the pointer's on it. The keys (⌘= ⌘- ⌘0) are handled here too.
 */
import { useEffect, useRef, useState } from 'react'
import { SwapText } from './pages/SwapText'
import { canZoom, canZoomIn, canZoomOut, useZoom, zoomBy, zoomKey, zoomReset } from './zoom'

/** How long it stays after the last change, and its exit (the menus'). */
const STAY_MS = 1600
const EXIT_MS = 100

export function ZoomPill() {
  const { level, dir, changes } = useZoom()
  const [shown, setShown] = useState(false)
  const [closing, setClosing] = useState(false)
  const [lastChanges, setLastChanges] = useState(changes)
  const over = useRef(false)
  const timer = useRef(0)

  if (lastChanges !== changes) {
    setLastChanges(changes)
    setShown(true)
    setClosing(false)
  }

  // Goes after a moment (not while the pointer's on it), fading as the menus do.
  const later = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      if (over.current) return
      setClosing(true)
      timer.current = window.setTimeout(() => {
        setShown(false)
        setClosing(false)
      }, EXIT_MS)
    }, STAY_MS)
  }
  useEffect(() => {
    if (shown && !closing) later()
  }, [changes, shown])
  useEffect(() => () => clearTimeout(timer.current), [])

  useEffect(() => {
    if (!canZoom()) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const key = zoomKey(e)
      if (key === null) return
      e.preventDefault()
      if (key === 0) zoomReset()
      else zoomBy(key)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  if (!shown) return null
  return (
    <div
      className="yl-dd yl-zoom"
      role="group"
      aria-label="Zoom"
      data-closing={closing || undefined}
      onPointerEnter={() => {
        over.current = true
        clearTimeout(timer.current)
      }}
      onPointerLeave={() => {
        over.current = false
        later()
      }}
    >
      <div className="yl-dd__card yl-zoom__card">
        <button
          className="yl-zoom__btn yl-hov"
          aria-label="Zoom out"
          disabled={!canZoomOut(level)}
          onClick={() => zoomBy(-1)}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M2.5 6h7" />
          </svg>
        </button>
        <span className="yl-zoom__level" aria-live="polite">
          <SwapText text={`${Math.round(level * 100)}%`} dir={dir} />
        </span>
        <button
          className="yl-zoom__btn yl-hov"
          aria-label="Zoom in"
          disabled={!canZoomIn(level)}
          onClick={() => zoomBy(1)}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M2.5 6h7M6 2.5v7" />
          </svg>
        </button>
        <button className="yl-zoom__reset yl-hov" disabled={level === 1} onClick={zoomReset}>
          Reset
        </button>
      </div>
    </div>
  )
}

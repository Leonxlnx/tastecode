import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { atRest } from './glide'
import { preventImageSelection, useImageMenu } from './ImageMenu'

const DELAY_MS = 220
const EXIT_MS = 100
const VIEW_EXIT_MS = 160
const GAP = 8

type Peek = { src: string; at: DOMRect }

const peekOf = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return null
  if (target.closest('.yl-inline__remove')) return null
  return target.closest<HTMLElement>('[data-peek]:not(.nd)')
}

export function ImagePeek() {
  const [peek, setPeek] = useState<Peek | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [view, setView] = useState<string | null>(null)
  const [viewLeaving, setViewLeaving] = useState(false)
  const [place, setPlace] = useState<{ left: number; top: number; below: boolean } | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const over = useRef<HTMLElement | null>(null)
  const timer = useRef(0)
  const viewTimer = useRef(0)
  const imageMenu = useImageMenu()

  useEffect(() => {
    const hide = () => {
      clearTimeout(timer.current)
      over.current = null
      setLeaving(true)
      timer.current = window.setTimeout(() => {
        setPeek(null)
        setLeaving(false)
      }, EXIT_MS)
    }
    const enter = (e: PointerEvent) => {
      const el = peekOf(e.target)
      if (el === over.current) return
      if (!el) {
        if (over.current) hide()
        return
      }
      clearTimeout(timer.current)
      over.current = el
      const show = () => {
        if (over.current !== el || !el.isConnected) return
        setLeaving(false)
        setPlace(null)
        setPeek({ src: el.dataset['peek']!, at: el.getBoundingClientRect() })
      }
      if (peek && !leaving) show()
      else timer.current = window.setTimeout(show, DELAY_MS)
    }
    const press = (e: MouseEvent) => {
      const el = peekOf(e.target)
      if (!el || e.button !== 0) return
      e.preventDefault()
      clearTimeout(timer.current)
      // One that is closing doesn't take this one along.
      clearTimeout(viewTimer.current)
      over.current = null
      setPeek(null)
      setViewLeaving(false)
      setView(el.dataset['peek']!)
    }
    // Composer chips are plain DOM nodes in the editable field.
    const down = (e: MouseEvent) => {
      if (peekOf(e.target)) preventImageSelection(e)
    }
    const showMenu = (e: MouseEvent) => {
      const el = peekOf(e.target)
      if (!el) return
      hide()
      imageMenu.show(e, el, el.dataset['peek']!)
    }
    document.addEventListener('mousedown', down, true)
    document.addEventListener('contextmenu', showMenu, true)
    document.addEventListener('pointerover', enter)
    document.addEventListener('click', press, true)
    addEventListener('blur', hide)
    return () => {
      document.removeEventListener('mousedown', down, true)
      document.removeEventListener('contextmenu', showMenu, true)
      document.removeEventListener('pointerover', enter)
      document.removeEventListener('click', press, true)
      removeEventListener('blur', hide)
    }
  })

  useEffect(
    () => () => {
      clearTimeout(timer.current)
      clearTimeout(viewTimer.current)
    },
    [],
  )

  useLayoutEffect(() => {
    if (!peek || place || !card.current) return
    const box = atRest(card.current)
    const left = Math.round(
      Math.min(
        Math.max(peek.at.left + peek.at.width / 2 - box.width / 2, 8),
        innerWidth - box.width - 8,
      ),
    )
    const above = peek.at.top - GAP - box.height
    const below = above < 8
    setPlace({ left, top: Math.round(below ? peek.at.bottom + GAP : above), below })
  })

  const close = () => {
    setViewLeaving(true)
    clearTimeout(viewTimer.current)
    viewTimer.current = window.setTimeout(() => {
      setView(null)
      setViewLeaving(false)
    }, VIEW_EXIT_MS)
  }

  useEffect(() => {
    if (!view || imageMenu.open) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    addEventListener('keydown', key, true)
    return () => removeEventListener('keydown', key, true)
  })

  const root = document.querySelector('.nd') ?? document.body
  return (
    <>
      {peek &&
        createPortal(
          <div
            // Another picture's comes in at its own place.
            key={`${peek.at.left} ${peek.at.top} ${peek.src}`}
            ref={card}
            className="yl-dd yl-peek"
            aria-hidden
            data-side={place && !place.below ? 'above' : undefined}
            data-closing={leaving || undefined}
            style={
              place
                ? { left: place.left, top: place.top }
                : { left: 0, top: 0, visibility: 'hidden' }
            }
          >
            <img src={peek.src} alt="" draggable={false} />
          </div>,
          root,
        )}
      {view &&
        createPortal(
          <div
            className="yl-view"
            role="dialog"
            aria-label="Image"
            data-closing={viewLeaving || undefined}
            onClick={() => {
              if (!imageMenu.open) close()
            }}
          >
            <img src={view} alt="" draggable={false} {...imageMenu.menuOn(view)} />
          </div>,
          root,
        )}
      {imageMenu.menu}
    </>
  )
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { atRest } from './glide'
import { useImageMenu } from './ImageMenu'
import { PictureViewer, readyPicture, useOpened } from './PictureViewer'

const DELAY_MS = 220
const EXIT_MS = 100
const GAP = 8

type Peek = { src: string; at: DOMRect }

const peekOf = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return null
  if (target.closest('.yl-inline__remove')) return null
  return target.closest<HTMLElement>('[data-peek]:not(.nd)')
}

/** What the viewer calls it, and Download saves it as. */
const nameOf = (el: HTMLElement) => el.dataset['peekName'] || el.title || 'Image'

export function ImagePeek() {
  const [peek, setPeek] = useState<Peek | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [view, setView] = useState<{ src: string; name: string } | null>(null)
  const opened = useOpened()
  const [place, setPlace] = useState<{ left: number; top: number; below: boolean } | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const over = useRef<HTMLElement | null>(null)
  const timer = useRef(0)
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
      // It is pressed next, more often than not.
      void readyPicture(el.dataset['peek']!)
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
      if (!el || e.button !== 0 || e.ctrlKey) return
      // Prevented as it goes down, the mousedown that `down` waits for would never come.
      if (e.type === 'click') e.preventDefault()
      clearTimeout(timer.current)
      over.current = null
      setPeek(null)
      setView({ src: el.dataset['peek']!, name: nameOf(el) })
      opened.open()
    }
    // A mouse opens it as it goes down (`opensOnPress`); the click is for everything else.
    const pressed = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') press(e)
    }
    // Composer chips are plain DOM nodes in the editable field: the caret stays where it is, and
    // macOS doesn't select the picture.
    const down = (e: MouseEvent) => {
      if (peekOf(e.target)) e.preventDefault()
    }
    const showMenu = (e: MouseEvent) => {
      const el = peekOf(e.target)
      if (!el) return
      hide()
      imageMenu.show(e, el, el.dataset['peek']!)
    }
    document.addEventListener('pointerdown', pressed, true)
    document.addEventListener('mousedown', down, true)
    document.addEventListener('contextmenu', showMenu, true)
    document.addEventListener('pointerover', enter)
    document.addEventListener('click', press, true)
    addEventListener('blur', hide)
    return () => {
      document.removeEventListener('pointerdown', pressed, true)
      document.removeEventListener('mousedown', down, true)
      document.removeEventListener('contextmenu', showMenu, true)
      document.removeEventListener('pointerover', enter)
      document.removeEventListener('click', press, true)
      removeEventListener('blur', hide)
    }
  })

  useEffect(() => () => clearTimeout(timer.current), [])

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
      {view && opened.at > 0 && (
        <PictureViewer key={opened.at} src={view.src} name={view.name} onClose={opened.close} />
      )}
      {imageMenu.menu}
    </>
  )
}

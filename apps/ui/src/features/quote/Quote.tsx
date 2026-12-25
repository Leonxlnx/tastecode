/**
 * Quote part of a reply in your next message: select it, press Quote, and it stands in the chat
 * box as a quote with the caret after it. The button is there only while something in a reply is
 * selected. It listens to the pointer and the keys alone, so an answer that streams costs nothing.
 * Styles: styles/features/quote.css.
 */
import { useEffect, useRef, useState } from 'react'
import { addWords } from '../../chat/refill'
import { quoteOf, selectedIn } from './quote'
import '../../styles/features/quote.css'

type Shown = { text: string; x: number; y: number }

/** Room the button needs over the words, and how near the window's edge it goes. */
const OVER = 36
const EDGE = 48

export function Quote() {
  const [shown, setShown] = useState<Shown | null>(null)
  const place = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const thread = place.current?.closest('.yl-thread')
    if (!thread) return
    const look = () => {
      const field = thread.querySelector('.yl-chat__field')
      const selected = field ? selectedIn(thread) : null
      if (!selected) return setShown(null)
      const { box, text } = selected
      const top = thread.querySelector('.yl-thread__scroll')?.getBoundingClientRect().top ?? 0
      const middle = box.left + box.width / 2
      setShown({
        text,
        x: Math.max(EDGE, Math.min(window.innerWidth - EDGE, middle)),
        // Over the words; under them where that is out of the transcript's sight.
        y: box.top - OVER >= top ? box.top - OVER : box.bottom + 8,
      })
    }
    // After the press: the browser takes the old selection away only then.
    const later = () => window.setTimeout(look)
    const onPointerUp = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest('.f-quote'))) later()
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey || e.key === 'Shift') later()
    }
    // Copied, typed over or clicked away: nothing is selected any more.
    const onSelection = () => {
      if (document.getSelection()?.isCollapsed !== false) setShown(null)
    }
    const hide = () => setShown(null)
    const scroller = thread.querySelector('.yl-thread__scroll')
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('selectionchange', onSelection)
    scroller?.addEventListener('scroll', hide, { passive: true })
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('selectionchange', onSelection)
      scroller?.removeEventListener('scroll', hide)
      window.removeEventListener('resize', hide)
    }
  }, [])

  const quote = () => {
    const field = place.current
      ?.closest('.yl-thread')
      ?.querySelector<HTMLElement>('.yl-chat__field')
    if (field && shown) addWords(field, `${quoteOf(shown.text)}\n\n`)
    setShown(null)
  }

  return (
    <>
      <span ref={place} hidden />
      {shown && (
        <button
          ref={(button) => {
            if (button && !button.matches(':popover-open')) button.showPopover?.()
          }}
          popover="manual"
          className="f-quote"
          style={{ left: shown.x, top: shown.y }}
          // The words stay selected, and the focus where it is, until it is pressed.
          onPointerDown={(e) => e.preventDefault()}
          onClick={quote}
        >
          Quote
        </button>
      )}
    </>
  )
}

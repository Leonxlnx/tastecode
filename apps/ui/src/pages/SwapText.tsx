import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { lettersOf } from '../names'
import '../styles/swap-text.css'
import { reducedMotion } from './motion'

const LETTER_MS = 460
const STAGGER_MS = 22
/** All the letters of a text set off within this: a chat's title of 160 letters, at a short
    label's pace, lay over the new one for four seconds. */
const RUN_MS = 440
/** What the box carries while its text swaps. */
const PROPS = ['--yl-swap-to', '--yl-swap-d', '--yl-swap-p', '--yl-swap-step']
const stepOf = (letters: number) => Math.min(STAGGER_MS, RUN_MS / letters)

export const SWAP_WIDTH_MS = 460

/** Told by a box as its word changes, before it goes over to its new width. */
export const WORD_CHANGED = 'yl-word'

/** `seen`: its letters from this one on lie past what its place shows (`room`). */
type Item = { text: string; key: number; out: boolean; dir: number; seen: number }

/** How many of a word's letters start within `room`. */
const within = (word: Element | null | undefined, room: number) => {
  if (!word || room === Infinity) return Infinity
  const at = [...word.children].findIndex((ch) => (ch as HTMLElement).offsetLeft >= room)
  return at < 0 ? Infinity : at
}

/** A letter on the move is drawn as a picture of its own in every frame: those that show nothing
    (a space, one past the end of its place) keep still. */
const letters = (text: string, seen = Infinity) =>
  lettersOf(text).map((ch, i) => (
    <span
      key={i}
      className="nd-swap__ch"
      data-unseen={ch === ' ' || i >= seen || undefined}
      style={{ '--i': i } as CSSProperties}
    >
      {ch}
    </span>
  ))

export function SwapText({
  // A word that isn't there (a level a picker doesn't list): no letters, not a blank window.
  text: textIn,
  dir: dirIn,
  className: classNameIn,
  still: stillIn,
  room: roomIn,
}: {
  text: string
  dir?: 1 | -1
  still?: boolean
  className?: string
  /** The most of it its place shows, in pixels; the rest is cut off. */
  room?: number
}) {
  const text = textIn ?? ''
  const dir = dirIn ?? 1
  const className = classNameIn ?? ''
  const still = stillIn ?? false
  const room = roomIn ?? Infinity
  const [items, setItems] = useState<Item[]>([{ text, key: 0, out: false, dir: 0, seen: Infinity }])
  const box = useRef<HTMLSpanElement>(null)
  const measure = useRef<HTMLSpanElement>(null)
  const last = useRef({ text, key: 0 })
  const timers = useRef<number[]>([])

  useLayoutEffect(() => {
    if (text === last.current.text) return
    const was = last.current.text
    const key = last.current.key + 1
    last.current = { text, key }
    const el = box.current
    const longest = Math.max(text.length, was.length, 8)
    // With less motion nothing would take the old word away: it stood under the new one.
    if (still || reducedMotion()) {
      if (el) {
        el.style.width = ''
        delete el.dataset['easing']
        delete el.dataset['anchor']
        for (const name of PROPS) el.style.removeProperty(name)
      }
      setItems([{ text, key, out: false, dir: 0, seen: Infinity }])
      return
    }
    const seen = within(measure.current, room)
    const wasSeen = within(el?.querySelector('.nd-swap__word:not([data-out])'), room)
    if (el) {
      const from = el.getBoundingClientRect()
      const whole = measure.current?.getBoundingClientRect().width ?? from.width
      // A place that shows less of it than the whole (the chat box's row where it is narrow), told
      // first that the word is another one: how much it shows of it depends on that.
      el.dispatchEvent(new Event(WORD_CHANGED, { bubbles: true }))
      const { maxWidth } = getComputedStyle(el)
      const most = maxWidth.endsWith('px') ? parseFloat(maxWidth) : Infinity
      const to = Math.min(whole, most)
      el.style.transition = 'none'
      el.style.width = `${to}px`
      // Its new place as it ends up in: at rest some boxes give way to the word that is still in
      // them, and would not show which side the new one grows to.
      el.style.setProperty('--yl-swap-to', `${to}px`)
      el.style.setProperty('--yl-swap-d', `${to - from.width}px`)
      el.style.setProperty('--yl-swap-p', '1')
      el.dataset['easing'] = ''
      if (Math.abs(to - from.width) > 0.1) {
        // Only what grew to the left is held on the right: with no room to grow neither side moves.
        const now = el.getBoundingClientRect()
        if (
          whole <= most &&
          Math.abs(now.right - from.right) < 0.1 &&
          Math.abs(now.left - from.left) > 0.1
        ) {
          el.dataset['anchor'] = 'end'
        } else delete el.dataset['anchor']
      }
      el.style.setProperty('--yl-swap-p', '0')
      el.style.setProperty('--yl-swap-step', `${stepOf(longest)}ms`)
      void el.offsetWidth
      el.style.transition = ''
      el.style.setProperty('--yl-swap-p', '1')
    }
    setItems((list) => [
      ...list.filter((i) => !i.out).map((i) => ({ ...i, out: true, dir, seen: wasSeen })),
      { text, key, out: false, dir, seen },
    ])
    const done = LETTER_MS + stepOf(longest) * longest
    timers.current.push(
      window.setTimeout(() => {
        setItems((list) =>
          list
            .filter((i) => !i.out || i.key > key)
            .map((i) => (i.key === key ? { ...i, dir: 0 } : i)),
        )
        if (last.current.key === key && box.current) {
          box.current.style.width = ''
          delete box.current.dataset['easing']
          for (const name of PROPS) box.current.style.removeProperty(name)
        }
      }, done),
    )
  }, [text, dir, still])

  useLayoutEffect(() => () => timers.current.forEach(clearTimeout), [])

  return (
    <span ref={box} className={`nd-swap ${className}`}>
      <span ref={measure} className="nd-swap__measure" aria-hidden>
        {letters(text)}
      </span>
      {items.map((item) => (
        <span
          key={item.key}
          className="nd-swap__word"
          data-out={item.out || undefined}
          data-dir={item.dir || undefined}
          aria-hidden={item.out || undefined}
        >
          {letters(item.text, item.seen)}
        </span>
      ))}
    </span>
  )
}

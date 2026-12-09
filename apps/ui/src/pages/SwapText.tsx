/**
 * Text that changes beautifully: when it changes, the old word's letters
 * lift away one after another, fading and blurring as they go, while the new
 * word's letters rise into place behind them, from soft and blurred to
 * sharp. The space it takes eases from the old word's width to the new
 * one's, so what sits beside it glides over instead of jumping.
 *
 * `dir` turns it round: -1 and the letters fall instead (a level going down,
 * say). Styles: swap-text.css, and Yolren's over them in desktop.css.
 *
 * Yolren's changes, so no letter shifts as a swap ends. A letter on the move
 * is on a layer of its own, and a layer is placed on whole pixels: carried
 * sideways by layout it steps a pixel at a time, each letter on its own, and
 * it stays off its place for as long as it keeps the layer. So:
 * - the words hold to the end of the box that stays put (`data-anchor`): its
 *   right end in a row held by its right, like the model's name. The box
 *   still eases its width, but no letter moves sideways;
 * - the box is measured as letters, as it's drawn (plain text is kerned, so
 *   it came out a pixel narrower than the word in it);
 * - once the swap is over the word is plain again: no animation on it, and
 *   the box back to its own width.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import '../styles/swap-text.css'

/** How long a letter takes, and the beat between one letter and the next. */
const LETTER_MS = 460
const STAGGER_MS = 22

/** How long the box takes to ease to a new word's width (swap-text.css). Anything it pushes
    along is on the move for that long: don't swap a word in what's being pushed (its
    letters would be carried sideways, the one thing they can't do smoothly). */
export const SWAP_WIDTH_MS = 460

type Item = { text: string; key: number; out: boolean; dir: number }

/** A word as its letters, each a box of its own so each can move on its own. */
const letters = (text: string) =>
  [...text].map((ch, i) => (
    <span key={i} className="nd-swap__ch" style={{ '--i': i } as CSSProperties}>
      {ch}
    </span>
  ))

export function SwapText({
  // A word that isn't there (a level a picker doesn't list): no letters, not a blank window.
  text = '',
  dir = 1,
  className = '',
  still: stillIn,
}: {
  text: string
  dir?: 1 | -1
  still?: boolean
  className?: string
}) {
  const still = stillIn ?? false
  const [items, setItems] = useState<Item[]>([{ text, key: 0, out: false, dir: 0 }])
  const box = useRef<HTMLSpanElement>(null)
  const measure = useRef<HTMLSpanElement>(null)
  const last = useRef({ text, key: 0 })
  const timers = useRef<number[]>([])

  useLayoutEffect(() => {
    if (text === last.current.text) return
    const was = last.current.text
    const key = last.current.key + 1
    last.current = { text, key }
    // The width: from what it is now to the new word's (the measure holds it already), eased.
    const el = box.current
    if (still) {
      if (el) {
        el.style.width = ''
        delete el.dataset['easing']
        delete el.dataset['anchor']
        for (const name of ['--yl-swap-to', '--yl-swap-d', '--yl-swap-p'])
          el.style.removeProperty(name)
      }
      setItems([{ text, key, out: false, dir: 0 }])
      return
    }
    if (el) {
      const from = el.getBoundingClientRect()
      const to = measure.current?.getBoundingClientRect().width ?? from.width
      el.style.transition = 'none'
      delete el.dataset['easing']
      el.style.width = `${to}px`
      // Which end of the box stays where it is as its width changes: the words hold to it.
      if (Math.abs(to - from.width) > 0.1) {
        if (Math.abs(el.getBoundingClientRect().right - from.right) < 0.1) {
          el.dataset['anchor'] = 'end'
        } else delete el.dataset['anchor']
      }
      // The width eases in whole pixels, landing on the new word's exactly (desktop.css,
      // `.nd-swap[data-easing]`): what it pushes along (the model, beside the effort) moves
      // a whole pixel at a time as one piece, rather than its letters being drawn anew at
      // every fraction of a pixel, which made them twitch on a 100% screen (the user's
      // report). `style.width` still says where it's going (EffortPicker reads it).
      el.style.setProperty('--yl-swap-to', `${to}px`)
      el.style.setProperty('--yl-swap-d', `${to - from.width}px`)
      el.style.setProperty('--yl-swap-p', '0')
      el.dataset['easing'] = ''
      void el.offsetWidth
      el.style.transition = ''
      el.style.setProperty('--yl-swap-p', '1')
    }
    setItems((list) => [
      ...list.filter((i) => !i.out).map((i) => ({ ...i, out: true, dir })),
      { text, key, out: false, dir },
    ])
    // Once the last letter of either word is done, the old word leaves and the new one is
    // plain text again, in a box of its own width.
    const done = LETTER_MS + STAGGER_MS * Math.max(text.length, was.length, 8)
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
          for (const name of ['--yl-swap-to', '--yl-swap-d', '--yl-swap-p'])
            box.current.style.removeProperty(name)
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
          {letters(item.text)}
        </span>
      ))}
    </span>
  )
}

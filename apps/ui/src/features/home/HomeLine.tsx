import monaSans from '@fontsource-variable/mona-sans/files/mona-sans-latin-wdth-normal.woff2?url'
import { Fragment, useEffect, useState, type CSSProperties } from 'react'
import { preload } from 'react-dom'
import { reducedMotion } from '../../pages/motion'
import '../../styles/features/home.css'

/** The one sentence over New chat's box (Sable's home asks the same). */
export const HOME_LINE = 'What are we building?'

const WORDS = HOME_LINE.split(' ')

// Its letters are asked for as the window starts, not once the sentence is laid out, so it is
// never drawn in another font first (home.css: `font-display: block`).
preload(monaSans, { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' })

/** New chat has shown in this window: the line arrives once, later visits find it there. */
let arrived = false

/**
 * The line above the chat box on New chat, a word after the other as it arrives. Its place (it and
 * the box stand together in the middle of the page), its size, and when it steps aside (the
 * first-run sheet is up, or the page is too low for it) are CSS's (styles/features/home.css).
 */
export function HomeLine() {
  const [arrive] = useState(() => !arrived && !reducedMotion())
  useEffect(() => {
    arrived = true
  }, [])
  return (
    <div className="f-home-line">
      <h1 className="f-home-line__text" data-arrive={arrive || undefined}>
        {WORDS.map((word, at) => (
          <Fragment key={word}>
            {at > 0 && ' '}
            <span
              className="f-home-line__word"
              data-last={at === WORDS.length - 1 || undefined}
              style={{ '--at': at } as CSSProperties}
            >
              {word}
            </span>
          </Fragment>
        ))}
      </h1>
    </div>
  )
}

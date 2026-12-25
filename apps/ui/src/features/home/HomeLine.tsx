import { Fragment, useEffect, useState, type CSSProperties } from 'react'
import { reducedMotion } from '../../pages/motion'
import { useHomePicture } from '../backdrop/home'
import { decoded } from '../backdrop/scenes'
import '../../styles/features/home.css'

/** The one sentence over New chat's box (Sable's home asks the same). */
export const HOME_LINE = 'What are we building?'

const WORDS = HOME_LINE.split(' ')

/** The sentence's own face, as home.css sets it. */
const FACE = '500 expanded 58px "Mona Sans Variable"'

/** How long the sentence waits at most for its letters and for the picture behind it. */
const LIMIT_MS = 400

/** New chat has shown in this window: the line arrives once, later visits find it there. */
let arrived = false

const lettersThere = () => !('fonts' in document) || document.fonts.check(FACE, HOME_LINE)

async function lettersCame(): Promise<boolean> {
  if (lettersThere()) return true
  try {
    return (await document.fonts.load(FACE, HOME_LINE)).length > 0
  } catch {
    return false
  }
}

// The page has asked for the file (vite.config.ts); a face counts as there only once somebody wants it.
void lettersCame()

/**
 * The line above the chat box on New chat, a word after the other as it arrives. Its place (it and
 * the box stand together in the middle of the page), its size, and when it steps aside (the
 * first-run sheet is up, or the page is too low for it) are CSS's (styles/features/home.css).
 *
 * The first time in a window it waits until its letters are there and the picture behind it is
 * decoded, and the two arrive in one movement. Letters that are not there by the limit are not
 * waited for: the line is then set in the interface's font and stays in it until the page is
 * opened again, so nothing changes under the eye. Without animations it waits for its letters only.
 */
export function HomeLine() {
  const picture = useHomePicture()
  const [phase, setPhase] = useState<'wait' | 'arrive' | 'there'>(() =>
    arrived || (reducedMotion() && lettersThere()) ? 'there' : 'wait',
  )
  const [plain, setPlain] = useState(() => arrived && !lettersThere())
  const waiting = phase === 'wait'

  useEffect(() => {
    if (!waiting) {
      arrived = true
      return
    }
    let here = true
    let own = false
    const start = () => {
      if (!here) return
      here = false
      setPlain(!own)
      setPhase(reducedMotion() ? 'there' : 'arrive')
    }
    const limit = setTimeout(start, LIMIT_MS)
    const letters = lettersCame().then((came) => {
      own = came
    })
    void (reducedMotion() ? letters : Promise.all([letters, decoded(picture)])).then(start)
    return () => {
      here = false
      clearTimeout(limit)
    }
  }, [waiting, picture])

  return (
    <div className="f-home-line">
      <h1
        className="f-home-line__text"
        data-wait={waiting || undefined}
        data-arrive={phase === 'arrive' || undefined}
        data-plain={plain || undefined}
      >
        {WORDS.map((word, at) => {
          const last = at === WORDS.length - 1
          return (
            <Fragment key={word}>
              {at > 0 && ' '}
              <span
                className="f-home-line__word"
                data-last={last || undefined}
                style={{ '--at': at } as CSSProperties}
                onAnimationEnd={last ? () => setPhase('there') : undefined}
              >
                {word}
              </span>
            </Fragment>
          )
        })}
      </h1>
    </div>
  )
}

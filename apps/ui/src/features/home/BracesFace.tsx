/** Words between Syntax's own braces (the logo's), which open as far as the words need. */
import { useRef, useState, type CSSProperties } from 'react'
import { useWidthGlide } from './glide'
import { edited } from './letters'

/** The logo's left brace; the right one is its mirror. */
export function Brace({ right = false }: { right?: boolean }) {
  return (
    <svg className="f-brace" data-right={right || undefined} viewBox="300 253 197 518" aria-hidden>
      <path d="M392.19 253.44H496.64V357.89H434.18L467.97 482.3 430.08 512 467.97 541.7 434.18 666.11H496.64V770.56H392.19L310.27 676.35 344.06 547.33H300.03V476.67H344.06L310.27 347.65Z" />
    </svg>
  )
}

/** Both braces and the room beside the words, in em (home.css). */
export const AROUND = 1.5

/** The letters of a text set off one after the other, all of them within this. */
const RUN_MS = 260
const stepOf = (text: string) => Math.min(24, RUN_MS / Math.max(1, text.length))

type How = 'there' | 'said' | 'typed'

/** How it came stays with a letter: one typed behind it does not make it come again. */
function Letter({ how, nth, children }: { how: How; nth: number; children: string }) {
  const [came] = useState(how)
  return (
    <span className="f-letter" data-came={came} style={{ '--i': nth } as CSSProperties}>
      {children}
    </span>
  )
}

const letters = (text: string, how: How) =>
  [...text].map((one, i) => (
    <Letter key={i} how={how} nth={i}>
      {one}
    </Letter>
  ))

/** What it said before still stands there, going away: it is as wide as the box was. */
const wideWith = (box: HTMLElement, says: string) => {
  const ghost = document.createElement('span')
  ghost.className = 'f-braces__word'
  ghost.dataset['out'] = ''
  for (const one of says) {
    const letter = document.createElement('span')
    letter.className = 'f-letter'
    letter.textContent = one
    ghost.append(letter)
  }
  box.append(ghost)
  const width = parseFloat(getComputedStyle(ghost).width)
  ghost.remove()
  return width
}

/** The braces go a little past the word and settle on it. */
const OPEN = 'linear(0, 0.28 9%, 0.79 24%, 1.02 37%, 1.045 46%, 1.03 57%, 1.002 76%, 1)'
const timing = (was: string, now: string): KeyframeAnimationOptions =>
  edited(was, now)
    ? { duration: 180, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' }
    : { duration: 640, easing: OPEN }

type Word = { key: number; at: number; text: string; how: How }

export function BracesFace({
  phrases,
  at,
}: {
  phrases: readonly string[]
  /** Counts up: which of them stands there. */
  at: number
}) {
  const text = phrases[at % phrases.length]!
  const [{ now, out }, setWords] = useState<{ now: Word; out?: Word }>({
    now: { key: 0, at, text, how: 'there' },
  })
  if (now.text !== text)
    setWords(
      now.at === at && edited(now.text, text)
        ? { now: { ...now, text, how: 'typed' }, ...(out ? { out } : {}) }
        : { now: { key: now.key + 1, at, text, how: 'said' }, out: now },
    )
  else if (now.at !== at) setWords({ now: { ...now, at }, ...(out ? { out } : {}) })
  const box = useRef<HTMLSpanElement>(null)
  useWidthGlide(box, text, wideWith, timing)

  const step = (word: Word) =>
    ({
      '--step': `${stepOf(word.text)}ms`,
      '--many': Math.max(1, [...word.text].length),
    }) as CSSProperties
  return (
    <span className="f-braces">
      <Brace />
      <span ref={box} className="f-braces__words">
        {out && (
          <span key={out.key} className="f-braces__word" data-out="" style={step(out)}>
            {letters(out.text, out.how)}
          </span>
        )}
        <span key={now.key} className="f-braces__word" style={step(now)}>
          {letters(now.text, now.how)}
        </span>
      </span>
      <Brace right />
    </span>
  )
}

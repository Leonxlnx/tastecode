import type { ReactNode } from 'react'

/** A longer word (a path, an address) may not fit a line of its own: it can end one at a hyphen. */
const LONG = 40
/** Hyphens with the letter after them: anywhere in a word, and only where a long one begins. */
const ANY = /-+[^\s-]/gu
const FIRST = /(?<=^["'`({[]*)-+[^\s-]/gu

/**
 * A whole command, over as many lines as it needs. The browser may end a line after any hyphen,
 * and a flag lost its dash that way: "… -" and on the next line "Command". A hyphen stays with the
 * letter after it here, so such a word goes to the next line in one piece; one that is wider than
 * the line is still broken. It is done by the style alone: a no-break hyphen in the text would come
 * along when the command is copied.
 */
export function CommandText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  let at = 0
  for (const word of text.matchAll(/\S+/g)) {
    if (!word[0].includes('-')) continue
    for (const hyphen of word[0].matchAll(word[0].length > LONG ? FIRST : ANY)) {
      const start = word.index + hyphen.index
      if (start > at) parts.push(text.slice(at, start))
      at = start + hyphen[0].length
      parts.push(
        <span key={start} className="yl-tl__hyphen">
          {hyphen[0]}
        </span>,
      )
    }
  }
  if (at < text.length) parts.push(text.slice(at))
  return parts
}

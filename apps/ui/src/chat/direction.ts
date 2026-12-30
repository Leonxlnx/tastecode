/**
 * Which way words read. An answer in Arabic, Hebrew or Persian was laid out from the left, as
 * English is: its full stops stood at the wrong end, a sentence with a file's name in it came
 * apart around the name, and lists had their numbers on the wrong side. A paragraph reads the way
 * its first letter does, as in every text editor; code and addresses in it have no say.
 */
export type Direction = 'rtl' | 'ltr'

/** Letters of the scripts that read from the right. */
const FROM_RIGHT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/
const LETTER = /\p{L}/u
/** Code, a link's address and an address: words in Latin letters whatever the text around them
    is in. */
const NAMES = /`[^`]*`|\]\([^)\n]*\)|https?:\/\/\S+/g
/** A run of what paths and files' names are written with. Whether it is one is looked at after it
    is found: asked in the same expression, a long run without a dot was read again from each of
    its letters (a second for a key of 20,000, each time a piece of the answer came). */
const RUN = /(?:\b[a-z]:(?=[\\/]))?[\w.@~\\/-]+/gi
const nameless = (run: string) => {
  const at = run.search(/[\\/.]/)
  return at >= 0 && /\w/.test(run.slice(at)) ? ' ' : run
}

/** The direction the words need said, or nothing where they read as what is `around` them. */
export function directionOf(text: string, around: Direction = 'ltr'): Direction | undefined {
  // Nearly every text ends here.
  if (around === 'ltr' && !FROM_RIGHT.test(text)) return undefined
  const first = LETTER.exec(text.replace(NAMES, ' ').replace(RUN, nameless))?.[0]
  if (!first) return undefined
  const own = FROM_RIGHT.test(first) ? 'rtl' : 'ltr'
  return own === around ? undefined : own
}

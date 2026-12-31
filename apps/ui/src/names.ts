/** The longest name a chat or a project keeps. */
export const LONGEST_NAME = 120

/** Nothing of it could be seen. */
const BLANK = /^[\s\p{Cf}]*$/u

/** Letters that never join with their neighbours, as nearly every text has only. */
const PLAIN = /^[\u0020-\u024f\u2010-\u2026]*$/

/** The letters a person sees in a text: an emoji of several parts is one of them. */
export const lettersOf = (text: string): string[] =>
  PLAIN.test(text)
    ? [...text]
    : Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment)

/** A name inside a sentence, a long one cut. */
export function quoted(name: string): string {
  const letters = lettersOf(name)
  return `“${letters.length > 40 ? `${letters.slice(0, 39).join('').trimEnd()}…` : name}”`
}

/**
 * A name as it is kept, whoever typed it: one line, no space around it, and no longer than
 * `LONGEST_NAME`, cut between two letters (an emoji of several parts stays whole or goes whole).
 * Empty for one that has nothing to see in it: then the old name stays.
 */
export function cleanName(typed: string): string {
  const name = typed.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  if (BLANK.test(name)) return ''
  if (name.length <= LONGEST_NAME) return name
  let end = 0
  for (const { index, segment } of new Intl.Segmenter().segment(name)) {
    if (index + segment.length > LONGEST_NAME) break
    end = index + segment.length
  }
  return name.slice(0, end).trimEnd()
}

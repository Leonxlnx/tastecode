/** The longest name a chat or a project keeps. */
export const LONGEST_NAME = 120

/** Nothing of it could be seen. */
const BLANK = /^[\s\p{Cf}]*$/u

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

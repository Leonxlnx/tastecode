/** The command of a check, as it is typed and as the server takes it. */
import type { FleetRecipe } from '@harness/contracts'

/** What the server's contract takes (FleetShareSchema). */
export const MOST_ARGS = 64
const LONGEST_ARG = 2048

/**
 * The program and its arguments, as they are typed into one line. Spaces part them, and quotes keep
 * together what has some in it. Nothing else has a meaning: no shell ever sees the line, so a pipe or
 * a variable is a word like any other. `open`: a quote was begun and not ended.
 */
export function wordsOf(line: string): { words: string[]; open: boolean } {
  const words: string[] = []
  let word: string | null = null
  let quote = ''
  for (const sign of line) {
    if (quote) {
      if (sign === quote) quote = ''
      else word += sign
    } else if (sign === '"' || sign === "'") {
      quote = sign
      word ??= ''
    } else if (/\s/.test(sign)) {
      if (word !== null) words.push(word)
      word = null
    } else word = (word ?? '') + sign
  }
  if (word !== null) words.push(word)
  return { words, open: quote !== '' }
}

/** What a check runs, once its line is whole. */
export function checkRecipe(line: string): Extract<FleetRecipe, { kind: 'check' }> | null {
  const { words, open } = wordsOf(line)
  const [executable, ...args] = words
  if (open || !executable || args.length > MOST_ARGS) return null
  return args.every((one) => one.length <= LONGEST_ARG) ? { kind: 'check', executable, args } : null
}

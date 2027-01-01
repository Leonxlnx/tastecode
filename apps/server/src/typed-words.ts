/**
 * What the user typed of a message. A message can also hold text from elsewhere: the end of a
 * failed job's log, the text of a pasted file, the lines a review comment is about. Such text
 * can say anything, so where the user's own words allow something (a sub-agent on another
 * provider), only what is left here counts:
 *
 * - no fenced block and no line quoted with `>`, which is how the app and people quote,
 * - none of the files listed at the end, with their text (ATTACHED_FILES_HEADING),
 * - none of the marks that stand among the words for what is attached (ATTACHED_MARK),
 * - no line in which the app says where code stands: for the editor (EDITOR_PLACE_END) and over
 *   the lines a review comment is about. A path can hold spaces and need not end like a file,
 * - no web address and no name of a file: `https://example.com/codex` asks for nobody.
 */
import { ATTACHED_FILES_HEADING, EDITOR_PLACE_END } from '@harness/contracts'

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const QUOTE = /^ {0,3}>/
/** `[File: codex notes.md]`, and a picture its agent cannot take: `[codex 1.png] (not attached: …`. */
const ATTACHED_MARK = /\[(?:File: [^[\]\n]*\]|[^[\]\n]*\](?= \(not attached:))/g
/** `src/codex/run.ts:12`, `codex.md,`: a word that ends as a file's name does. */
const FILE_NAME = /[\w-]\.[a-z][a-z\d]{0,7}(?::\d+(?:-\d+)?)?[^\w\s]*$/
/** `src/my codex/Makefile:12-14 (removed)`: a review comment's place, as the app writes it. */
const COMMENT_PLACE = /:\d+(?:-\d+)?(?: \(removed\))?$/
/** Word by word, so the cost grows with the message and no faster. */
const isPlace = (word: string) => word.includes('://') || FILE_NAME.test(word)

/** The answers in a reply to an agent's form: what follows the label of each line. */
export function formAnswers(reply: string): string {
  return reply
    .split('\n')
    .map((line) => {
      // A label can hold a colon too. What is left out of an answer then only counts for less.
      const end = line.lastIndexOf(': ')
      return end < 0 ? '' : line.slice(end + 2)
    })
    .join('\n')
}

/** What is left of a message without web addresses and names of files. */
export const withoutPlaces = (typed: string): string =>
  typed.replace(/\S+/g, (word) => (isPlace(word) ? ' ' : word))

export const typedWords = (message: string): string => withoutPlaces(typedText(message))

/** The same with the addresses and files the user names: part of what they said, if not of whom. */
export function typedText(message: string): string {
  const typed: string[] = []
  let fence: string | undefined
  const lines = message.split(ATTACHED_FILES_HEADING, 1)[0]!.split('\n')
  /** The app's own line: a place at the start of a paragraph, right over the quoted code. */
  const isCommentPlace = (at: number) =>
    lines[at - 1] === '' && COMMENT_PLACE.test(lines[at]!) && QUOTE.test(lines[at + 1] ?? '')
  for (const [at, line] of lines.entries()) {
    const [, marks = '', rest = ''] = FENCE.exec(line) ?? []
    if (fence !== undefined) {
      if (marks.startsWith(fence) && !rest.trim()) fence = undefined
    } else if (marks && !(marks.startsWith('`') && rest.includes('`'))) fence = marks
    else if (!QUOTE.test(line) && !line.endsWith(EDITOR_PLACE_END) && !isCommentPlace(at))
      typed.push(line)
  }
  return typed.join('\n').replace(ATTACHED_MARK, ' ')
}

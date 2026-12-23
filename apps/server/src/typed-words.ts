/**
 * What the user typed of a message. A message can also hold text from elsewhere: the end of a
 * failed job's log, the text of a pasted file, the lines a review comment is about. Such text
 * can say anything, so where the user's own words allow something (a sub-agent on another
 * provider), only what is left here counts:
 *
 * - no fenced block and no line quoted with `>`, which is how the app and people quote,
 * - none of the files listed at the end, with their text (ATTACHED_FILES_HEADING),
 * - none of the marks that stand among the words for what is attached (ATTACHED_MARK),
 * - no web address and no name of a file: `https://example.com/codex` asks for nobody.
 */
import { ATTACHED_FILES_HEADING } from '@harness/contracts'

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const QUOTE = /^ {0,3}>/
/** `[File: codex notes.md]`, and a picture its agent cannot take: `[codex 1.png] (not attached: …`. */
const ATTACHED_MARK = /\[(?:File: [^[\]\n]*\]|[^[\]\n]*\](?= \(not attached:))/g
/** `src/codex/run.ts:12`, `codex.md,`: a word that ends as a file's name does. */
const FILE_NAME = /[\w-]\.[a-z][a-z\d]{0,7}(?::\d+(?:-\d+)?)?[^\w\s]*$/
/** Word by word, so the cost grows with the message and no faster. */
const isPlace = (word: string) => word.includes('://') || FILE_NAME.test(word)

export function typedWords(message: string): string {
  const typed: string[] = []
  let fence: string | undefined
  for (const line of message.split(ATTACHED_FILES_HEADING, 1)[0]!.split('\n')) {
    const [, marks = '', rest = ''] = FENCE.exec(line) ?? []
    if (fence !== undefined) {
      if (marks.startsWith(fence) && !rest.trim()) fence = undefined
    } else if (marks && !(marks.startsWith('`') && rest.includes('`'))) fence = marks
    else if (!QUOTE.test(line)) typed.push(line)
  }
  return typed
    .join('\n')
    .replace(ATTACHED_MARK, ' ')
    .replace(/\S+/g, (word) => (isPlace(word) ? ' ' : word))
}

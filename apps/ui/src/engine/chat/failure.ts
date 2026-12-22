/**
 * Why a step failed, in one line for its row: read once, when the step ends.
 */
import type { Item } from '../core/dev'

/** A line with words in it (not a rule, a brace, a row of dots). */
const WORDS = /[\p{L}\p{N}]{2}/u
/** What programs say when something is wrong. */
const WRONG =
  /error\b|err!|errors\b|\bfail(?:ed|s|ure|ures)?\b|\bfatal\b|exception\b|\bpanic|\bdenied\b|\bcannot\b|\bcan't\b|\bcould not\b|not found\b|\bno such\b|\bnot recognized\b|timed out/i
/** "0 errors", "no failures": a line that says the opposite. */
const NONE_WRONG = /\b(?:0|no) (?:errors?|fail(?:ed|ures?))\b/i
/** A diff's own lines, which stand before a failed edit's reason. */
const DIFF_LINE = /^(?:[-+ @\\]|diff |index |new file|deleted file)/
/** How Claude Code marks a tool's refusal. */
const MARKS = /<\/?tool_use_error>/g

const WHY_MAX = 200

/**
 * `text`: what the step gave. A command says somewhere in its output what went wrong: its first
 * line that reads like that, else its last one. Anything else answers with the reason itself.
 */
export function failureOf(type: Item['type'], text: string | undefined): string | undefined {
  const said = type === 'file_change' ? afterDiff(text) : text
  if (!said) return undefined
  const lines = said
    .replace(MARKS, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => WORDS.test(line))
  const line =
    type === 'command'
      ? (lines.find((one) => WRONG.test(one) && !NONE_WRONG.test(one)) ?? lines.at(-1))
      : lines[0]
  return line && line.length > WHY_MAX ? `${line.slice(0, WHY_MAX)}…` : line
}

/** A failed edit's reason: it comes after the diff the edit would have made. */
function afterDiff(text: string | undefined): string | undefined {
  const at = text?.lastIndexOf('\n\n') ?? -1
  const tail = at < 0 ? text : text!.slice(at + 2)
  return tail && !DIFF_LINE.test(tail) ? tail : undefined
}

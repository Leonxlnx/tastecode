/**
 * Why a step failed, in one line for its row: read once, when the step ends.
 */
import type { Item } from '../core/dev'

/** A line with words in it (not a rule, a brace, a row of dots). */
const WORDS = /[\p{L}\p{N}]{2}/u
/** What programs say when something is wrong. */
const WRONG =
  /error\b|err!|errors\b|\bfail(?:ed|s|ure|ures)?\b|\bfatal\b|exception\b|\bpanic|\bdenied\b|\bcannot\b|\bcan't\b|\bcould not\b|not found\b|\bno such\b|\bnot recognized\b|timed out/i
/** How they mark it, so that no title or sentence that only speaks of errors reads like it. */
const MARKED =
  /^\s*(?:FAIL(?:ED|URE)?\b|-{3} FAIL\b|not ok\b|\[?ERROR\b|[✗✘✖✕×❌]|[A-Z]{1,4}\d{3,5}:|(?:fatal|panic): )|(?:[Ee]rror|ERROR|[Ee]xception)(?:\[\w+\])?:|\berror [A-Z]+\d+\b|\bFAILED$/
/** "0 errors", "no failures", "fail 0": words that say the opposite. */
const NONE_WRONG =
  /\b(?:0|no) (?:errors?|fail(?:ed|ures?))\b|\b(?:errors?|fail(?:ed|ures?)?)[:=]?\s*0(?=\s*(?:$|[,;|)]))/gi
/** A line about what went well: a test that passed, whatever its name says. */
const WENT_WELL =
  /^(?:[✓✔√✅]|(?:-{3} )?pass(?:ed)?\b(?!:)|ok\b)|(?:[✓✔√✅]|(?<!not )\bok|[^\d\s] passed)$/i
/** That a program it started failed, which the row's own exit code says. */
const EXIT = /\bexit(?:ed)?(?: with)?(?: code| status)\b/i
/** A word of a line, without the quotes, brackets and colons around it. */
const TOKEN = /[^\s:()[\]{}<>'"`,=]+/g
/** One that names something (a path, a file, `on-error`, `test_error`, `handleError`). */
const NAME = /[\\/_]|\w-\w|\.[a-z][a-z0-9]{0,4}$|^[a-z]+[A-Z]/
/** A diff's own lines, which stand before a failed edit's reason. */
const DIFF_LINE = /^(?:[-+ @\\]|diff |index |new file|deleted file)/
/** Only the mark: the row says itself that it failed. */
const BARE = /^\W*(?:FAIL(?:ED|URE)?|ERROR)\W*$/i
/** How Claude Code marks a tool's refusal. */
const MARKS = /<\/?tool_use_error>/g

/** What an agent's own programs write over what a step gave, and what is no answer at all. */
const OVER_IT =
  /^(?:Script (?:failed|completed)\b.*|Wall time\b.*|Chunk ID:.*|Original token count:.*|Output:|(?:Exit code|Process exited with code):? -?\d+|null|undefined|\[object Object\])$/
/** A field of data, which is no sentence. */
const FIELD = /^"[\w.-]+":/
/** The words in an answer that is data (`{"error":{"code":-32602,"message":"…"}}`): what says it
    best by its name, wherever it stands. */
const IN_DATA = ['message', 'error', 'reason', 'detail', 'text'].map(
  (name) => new RegExp(String.raw`"${name}"\s*:\s*"((?:\\.|[^"\\])+)`, 'i'),
)

const WHY_MAX = 200

/**
 * `text`: what the step gave. A command says somewhere in its output what went wrong: its first
 * line marked so, else the first that reads like it, else its last one; never one about what went
 * well. Anything else answers with the reason itself.
 */
export function failureOf(type: Item['type'], text: string | undefined): string | undefined {
  const said = type === 'file_change' ? afterDiff(text) : text
  if (!said) return undefined
  const plain = said.replace(MARKS, '')
  const lines = ((type === 'command' ? undefined : inData(plain)) ?? plain)
    .split('\n')
    .map((line) => (type === 'command' ? line : line.replace(/^\s*error:(?= )/, '')).trim())
    .filter((line) => WORDS.test(line) && !OVER_IT.test(line))
  const line = type === 'command' ? wrongIn(lines) : lines.find((one) => !FIELD.test(one))
  return line && line.length > WHY_MAX ? `${line.slice(0, WHY_MAX)}…` : line
}

/** What data says went wrong; undefined for a text that is none, or names nothing. */
function inData(text: string): string | undefined {
  // Its first field can stand in front of the rest already (tool-call-text.ts).
  if (!/^\s*(?:\w+:\s*)?[[{]\s*["{[]/.test(text)) return undefined
  const start = text.slice(0, 4000)
  for (const words of IN_DATA) {
    const said = words.exec(start)?.[1]
    if (said && WORDS.test(said)) return said.replace(/\\[nrt]/g, '\n').replace(/\\(.)/g, '$1')
  }
  return undefined
}

function wrongIn(lines: string[]): string | undefined {
  let reads: string | undefined
  let last: string | undefined
  for (const line of lines) {
    if (WENT_WELL.test(line) || BARE.test(line)) continue
    last = line
    const said = line
      .replace(TOKEN, (word) => (NAME.test(word) ? ' ' : word))
      .replace(NONE_WRONG, ' ')
    if (MARKED.test(said) && !EXIT.test(said)) return line
    if (WRONG.test(said)) reads ??= line
  }
  return reads ?? last
}

/** A failed edit's reason: it comes after the diff the edit would have made. */
function afterDiff(text: string | undefined): string | undefined {
  const at = text?.lastIndexOf('\n\n') ?? -1
  const tail = at < 0 ? text : text!.slice(at + 2)
  return tail && !DIFF_LINE.test(tail) ? tail : undefined
}

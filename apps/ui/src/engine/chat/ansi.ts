/**
 * A terminal's output as text to read. What a program draws with (colours, cursor moves, a window
 * title) is taken out, and a line it wrote over (a progress bar's carriage returns) shows as it
 * last stood, once.
 */

/* oxlint-disable no-control-regex -- a terminal's codes are control characters. */
const ANY = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/
/** Only as they start with ESC: a lone U+009D or U+009B, which could start one too, is what a
    closing quote turns into when a UTF-8 file is read as Windows text. One that never ends takes
    no more than its own line with it. */
const CODES =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b\u009c\r\n]*(?:\u0007|\u001b\\|\u009c)?|\u001b[PX^_](?:[^\u001b]*\u001b\\|[^\u001b\r\n]*)|\u001b[ -/]*[0-~]/g
const REST = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g
/** Back to the line's start, and the line cleared from there on. */
const TO_START = /\u001b\[[01]?G/g
const CLEAR_LINE = /\u001b\[[12]K/g
const CLEAR_REST = /\u001b\[0?K/g
/* oxlint-enable no-control-regex */
/** Stands for "nothing is behind this" while a line is drawn; the text itself has none left. */
const CLEARED = '\u0000'

export function plainOutput(text: string): string {
  if (!ANY.test(text)) return text
  return text
    .replaceAll(CLEARED, '')
    .replace(TO_START, '\r')
    .replace(CLEAR_LINE, `\r${CLEARED}`)
    .replace(CLEAR_REST, CLEARED)
    .replace(CODES, '')
    .replace(/\r+\n/g, '\n')
    .split('\n')
    .map((line) => (/[\r\b]/.test(line) ? drawn(line) : line))
    .join('\n')
    .replace(REST, '')
}

/** A line as it stands once everything written over it is. */
function drawn(line: string): string {
  let shown = ''
  for (const part of line.split('\r')) {
    const at = part.lastIndexOf(CLEARED)
    const now = back(part.replaceAll(CLEARED, ''))
    // What was longer stays behind it, unless the program cleared the rest of the line.
    shown = at >= 0 ? now : now + shown.slice(now.length)
  }
  return shown
}

/** Backspaces take the character before them (a spinner turning in place). */
function back(text: string): string {
  if (!text.includes('\b')) return text
  const kept: string[] = []
  for (const char of text) {
    if (char === '\b') kept.pop()
    else kept.push(char)
  }
  return kept.join('')
}

// A sign-in tool's own terminal, read for what it asks. New.
/* oxlint-disable no-control-regex -- a terminal's codes are control characters. */
const TOKEN =
  /\u001b\[([\d;?]*)([ -/]*[@-~])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b.|\r|\n|[^\u001b\r\n]+/g

/**
 * The line the cursor stands on, up to the cursor. A console on Windows goes to a line by its
 * place instead of a line break, and after a change of width it says the new one, paints the whole
 * screen anew and then puts the cursor back, so what was sent last need not be the line that waits.
 */
function cursorLine(output: string): string {
  const lines: string[] = []
  let row = 0
  let column = 0
  let width = Infinity
  for (const [token, numbers = '', code] of output.matchAll(TOKEN)) {
    if (token === '\n') row++
    else if (token === '\r') column = 0
    else if (code === 'H') {
      const [down, right] = numbers.split(';').map(Number)
      row = (down || 1) - 1
      column = (right || 1) - 1
    } else if (code === 'J' && numbers === '2') lines.length = 0
    else if (code === 'K') lines[row] = (lines[row] ?? '').slice(0, column)
    else if (code === 't') width = Number(/^8;\d+;(\d+)$/.exec(numbers)?.[1]) || width
    else if (!token.startsWith('\u001b')) {
      // What is longer than the screen is wide goes on in the next line.
      for (let rest = token; rest;) {
        if (column >= width) {
          row++
          column = 0
        }
        const part = rest.slice(0, width - column)
        const line = (lines[row] ?? '').padEnd(column)
        lines[row] = line.slice(0, column) + part + line.slice(column + part.length)
        column += part.length
        rest = rest.slice(part.length)
      }
    }
  }
  return (lines[row] ?? '').slice(0, column)
}

/** Whether the tool printed a question last ("Paste the code:") and waits at the end of its line. */
export function isAsking(output: string): boolean {
  const line = cursorLine(output.slice(-4000))
  return /\p{L}.*[:?>❯›]\s*$/u.test(line) && !line.includes('://')
}

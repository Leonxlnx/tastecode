/**
 * Code fences, read one way by all that splits a reply (Markdown.tsx, math.ts): what opens one
 * may say more than a language (```ts title="app.ts"```, ```js {1,3}```, ```12:14:src/app.ts```),
 * what closes one stands bare. So a fence with words after it never closes the block it is in,
 * and a line of text that starts with inline code (three backticks, closed on the line) is none.
 */
const OPEN = /^(\s*)(`{3,}(?!.*`)|~{3,})\s*(.*)$/
const CLOSE = /^\s*(`{3,}|~{3,})\s*$/

/** The code's language as its fence names it: the first word, or for a place in a file
    (`12:14:src/app.ts`) that file's extension. */
function langOf(info: string): string {
  const word = /^[^\s{,]*/.exec(info)![0]
  if (/^[\w+#.-]*$/.test(word)) return word
  return /\.([a-z][\w+#-]*)(?::[\d:-]*)?$/i.exec(word)?.[1] ?? ''
}

/** The fence a line opens outside a code block: how far it is set in, its marks, its language. */
export function fenceAt(line: string): { indent: number; mark: string; lang: string } | null {
  const open = OPEN.exec(line)
  return open && { indent: open[1]!.length, mark: open[2]!, lang: langOf(open[3]!) }
}

/** Whether a line closes the code block that `mark` opened. */
export function closesFence(line: string, mark: string): boolean {
  const close = CLOSE.exec(line)?.[1]
  return close !== undefined && close[0] === mark[0] && close.length >= mark.length
}

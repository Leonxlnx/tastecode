import { parseVisual, visualLines, visualMarkdown } from '../../../ui/src/chat/visualSpec'
import { number, words, toNumber } from '../../../ui/src/chat/visualWords'

// Some iOS versions of Hermes accept compact notation but silently ignore it.
// Give UIKit the original values for only the expanded figures in the desktop text.
const expanded = number(1284000) === new Intl.NumberFormat().format(1284000)
function compactValues(values: unknown[]): Record<string, number> | undefined {
  if (!expanded) return
  const result: Record<string, number> = {}
  function collect(value: unknown) {
    if (Array.isArray(value)) return value.forEach(collect)
    const n = toNumber(value)
    if (n !== null && Math.abs(n) >= 10000) result[number(n)] = n
  }
  collect(values)
  return result
}

// Keep the closing marker paired with its opener. A complete picture followed by
// another still arriving must never disappear under that second placeholder.
const fence =
  /^([ \t]*)(`{3,}|~{3,})[ \t]*visual[ \t]*(?:\r?\n([\s\S]*?)^[ \t]*\2[ \t]*(?=\r?$)|(?:\r?\n[\s\S]*)?(?![\s\S]))/gm

export function replyText(text: string, streaming: boolean): string {
  if (!text.includes('visual')) return text
  return text.replace(fence, (whole, _indent, _marker, body: string | undefined) => {
    if (body === undefined) return streaming ? '```visual\n…\n```' : whole
    try {
      const spec = parseVisual(body)
      if (!spec) return whole
      const lines = visualLines(spec)
      const markdown = visualMarkdown(spec)
      const rows = spec.type === 'table' || spec.type === 'compare' ? spec.rows : spec.items
      const compact = compactValues([rows, spec.series, spec.value, spec.max])
      const fields =
        spec.type === 'form' && Array.isArray(rows)
          ? rows
              .slice(0, 8)
              .filter(Array.isArray)
              .map((field) => ({
                label: words(field[0]).replace(/\s+/g, ' '),
                hint: typeof field[1] === 'string' ? field[1] : '',
                options: (Array.isArray(field[1])
                  ? field[1]
                  : Array.isArray(field[2])
                    ? field[2]
                    : []
                )
                  .map(words)
                  .filter(Boolean)
                  .slice(0, 6),
              }))
          : undefined
      const data = JSON.stringify({ ...spec, lines, markdown, compact, fields })
      return '```visual\n' + data + '\n```'
    } catch {
      // Excessively nested JSON can exceed the JS recursion limit in words().
      return whole
    }
  })
}

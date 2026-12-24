import { bench, describe } from 'vitest'
import { parseToolCall } from './tool-call-text.js'

const OPTIONS = { iterations: 20, time: 0, warmupIterations: 5, warmupTime: 0 }
const CALL_COUNT = 1_000

// Tool calls as an adapter writes them: the name, the arguments, then what the tool returned.
// Opening a chat reads every one of them into a row, output included.
const fileText = 'line of "file" content here, with a \\ backslash\n'.repeat(130)
const args = JSON.stringify({ file_path: '/Users/someone/work/app/src/file.ts', limit: 200 })
const textResult = `Read\n${args}\n${JSON.stringify({ content: [{ type: 'text', text: fileText }] })}`
const rowsResult = `mcp__github__list_issues\n{"state":"open"}\n${JSON.stringify(
  Array.from({ length: 60 }, (_, index) => ({ id: index, title: `Issue ${index}`, open: true })),
  null,
  2,
)}`
const plainResult = `Read\n${args}\n${fileText}`

function read(text: string): void {
  let seen = 0
  for (let index = 0; index < CALL_COUNT; index += 1) {
    if (parseToolCall(text).output) seen += 1
  }
  if (seen !== CALL_COUNT) throw new Error('missing output')
}

describe('reading 1,000 tool calls into their name, arguments and output', () => {
  bench('a 6 KB JSON result that is mostly one string', () => read(textResult), OPTIONS)
  bench('a 6 KB JSON result that is mostly structure', () => read(rowsResult), OPTIONS)
  bench('a 6 KB plain-text result', () => read(plainResult), OPTIONS)
})

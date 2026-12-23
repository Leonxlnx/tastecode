import { readFileSync } from 'node:fs'
import path from 'node:path'
import { transformAsync } from '@babel/core'
import { describe, expect, it } from 'vitest'

/*
 * The React compiler leaves out a component it can't read and says nothing: from then on every
 * piece of text that streams in draws all of the chat's rows again. A default in a component's
 * props is enough for that (`{ flat = false }`; the compiler knows no Babel 8 yet), and so is a
 * function in an effect that calls itself.
 */
describe('the chat goes through the React compiler', () => {
  it.each(['ChatView.tsx', 'LongRows.tsx', 'items.tsx', 'FindBar.tsx'])('%s', async (name) => {
    const file = path.join(import.meta.dirname, name)
    const left: string[] = []
    await transformAsync(readFileSync(file, 'utf8'), {
      filename: file,
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ['typescript', 'jsx'] },
      plugins: [
        [
          'babel-plugin-react-compiler',
          {
            logger: {
              logEvent: (
                _: string,
                event: { kind: string; fnLoc?: { start: { line: number } } | null },
              ) => {
                if (event.kind !== 'CompileSuccess')
                  left.push(`${event.kind} at line ${event.fnLoc?.start.line}`)
              },
            },
          },
        ],
      ],
    })
    expect(left).toEqual([])
  })
})

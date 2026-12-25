import { readFileSync } from 'node:fs'
import path from 'node:path'
import { transformAsync } from '@babel/core'
import { describe, expect, it } from 'vitest'

interface Heard {
  kind: string
  fnLoc?: { start: { line: number } } | null
  /** Why it was left out. */
  detail?: { reason?: string; options?: { reason?: string } }
}

/*
 * The React compiler leaves out a component it can't read and says nothing: from then on every
 * piece of text that streams in draws all of the chat's rows again. A default in a component's
 * props is enough for that (`{ flat = false }`; the compiler knows no Babel 8 yet), and so are
 * `||=` and a function in an effect that calls itself. Write such a line another way.
 */
describe('the chat goes through the React compiler', () => {
  it.each(['ChatView.tsx', 'LongRows.tsx', 'items.tsx', 'FindBar.tsx'])(
    '%s',
    async (name) => {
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
                logEvent: (_: string, { kind, fnLoc, detail }: Heard) => {
                  if (kind === 'CompileSuccess') return
                  const why = detail?.options?.reason ?? detail?.reason ?? kind
                  left.push(`the function at line ${fnLoc?.start.line}: ${why}`)
                },
              },
            },
          ],
        ],
      })
      expect(left).toEqual([])
      // The first one loads the whole compiler, which takes longer than five seconds on a busy machine.
    },
    60_000,
  )
})

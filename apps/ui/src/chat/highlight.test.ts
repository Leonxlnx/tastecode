import { languages } from '@codemirror/language-data'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  counted,
  fileOf,
  labelOf,
  paint,
  Painter,
  STREAM_MS,
  streamWait,
  warmCode,
  type Painted,
} from './highlight'

const grammar = (name: string) => languages.find((one) => one.name === name)!
const joined = (pieces: readonly (readonly [string, string])[]) =>
  pieces.map(([text]) => text).join('')
const kinds = (pieces: readonly (readonly [string, string])[], text: string) =>
  pieces.filter(([words]) => words === text).map(([, kind]) => kind)

describe('the language a fence names', () => {
  it('is said by its name, the word as written when it is not known, Plain text for none', () => {
    expect(labelOf('ts')).toBe('TypeScript')
    expect(labelOf('TSX')).toBe('TSX')
    expect(labelOf('bash')).toBe('Shell')
    expect(labelOf('pwsh')).toBe('PowerShell')
    expect(labelOf('py')).toBe('Python')
    expect(labelOf('patch')).toBe('Diff')
    expect(labelOf('nonsense-lang')).toBe('nonsense-lang')
    expect(labelOf('')).toBe('Plain text')
  })

  it('names the file a block downloads as', () => {
    expect(fileOf('ts')).toBe('code.ts')
    expect(fileOf('python')).toBe('code.py')
    expect(fileOf('dockerfile')).toBe('Dockerfile')
    expect(fileOf('')).toBe('code.txt')
    expect(fileOf('nonsense-lang')).toBe('code.txt')
  })
})

describe('what the first block needs', () => {
  it('is there before it: the font at once, the common grammars in free moments', async () => {
    const load = vi.fn(async (_font: string) => [])
    vi.stubGlobal('document', { fonts: { load } })
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 0))
    try {
      expect(grammar('JSON').support).toBeUndefined()
      warmCode()
      warmCode()
      expect(load).toHaveBeenCalledTimes(1)
      expect(load.mock.calls[0]![0]).toContain('Geist Mono Variable')
      await vi.waitFor(() => expect(grammar('JSON').support).toBeDefined(), 20_000)
      expect(grammar('TypeScript').support).toBeDefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('painting a block', () => {
  it('loads only the grammar a block needs, when it is first painted', async () => {
    expect(grammar('Rust').support).toBeUndefined()
    expect(grammar('Python').support).toBeUndefined()
    const pieces = await paint('py', 'def hello():\n    return "hi"  # greet\n')
    expect(pieces).not.toBeNull()
    expect(grammar('Python').support).toBeDefined()
    // Nothing else came with it.
    expect(grammar('Rust').support).toBeUndefined()
    expect(grammar('Go').support).toBeUndefined()
  })

  it('keeps every character and marks the kinds of word', async () => {
    const text = 'const answer: number = 42 // the answer\nexport function go() { return "x" }'
    const pieces = (await paint('ts', text))!
    expect(joined(pieces)).toBe(text)
    expect(kinds(pieces, 'const')).toEqual(['f-code-k'])
    expect(kinds(pieces, '42')).toEqual(['f-code-n'])
    expect(kinds(pieces, '// the answer')).toEqual(['f-code-c'])
    expect(kinds(pieces, '"x"')).toEqual(['f-code-s'])
  })

  it('reads the languages agents write most, the old modes too', async () => {
    const shell = (await paint('bash', 'echo "hi" # say it\nls -la'))!
    expect(kinds(shell, '# say it')).toEqual(['f-code-c'])
    const powershell = (await paint('powershell', 'Get-ChildItem -Path . # list'))!
    expect(joined(powershell)).toBe('Get-ChildItem -Path . # list')
    expect(powershell.some(([, kind]) => kind)).toBe(true)
    const json = (await paint('json', '{"a": true, "b": 1}'))!
    expect(kinds(json, 'true')).toEqual(['f-code-n'])
    const diff = (await paint('diff', '@@ -1 +1 @@\n-old\n+new\n'))!
    expect(diff.some(([, kind]) => kind === 'f-code-add')).toBe(true)
    expect(diff.some(([, kind]) => kind === 'f-code-del')).toBe(true)
  })

  it('leaves a block plain with no language, an unknown one, or past the size cap', async () => {
    expect(await paint('', 'plain words')).toBeNull()
    expect(await paint('nonsense-lang', 'plain words')).toBeNull()
    expect(await paint('ts', 'x'.repeat(200_001))).toBeNull()
  })

  it('reads a long block in slices, so the window can draw between them', async () => {
    // A string across the places where the colouring is cut stays one run.
    const line = (n: number) => `export const value${n} = compute(${n}, "text") // line ${n}\n`
    const text = Array.from({ length: 3000 }, (_, n) => line(n)).join('')
    await paint('ts', 'warm()')
    const before = counted.waits
    const pieces = (await paint('ts', text))!
    expect(counted.waits).toBeGreaterThan(before)
    expect(joined(pieces)).toBe(text)
    expect(kinds(pieces, 'const')).toHaveLength(3000)
    expect(pieces.filter(([, kind]) => kind === 'f-code-s')).toHaveLength(3000)
    expect(pieces.filter(([, kind]) => kind === 'f-code-c')).toHaveLength(3000)
  })

  // QA round 6, bug 50: once CodeMirror's list was loaded, ```text read as LaTeX, whose
  // extensions include "text".
  it('says a text fence is plain text, downloads it as .txt and leaves it plain', async () => {
    expect(await paint('py', 'x = 1')).not.toBeNull()
    for (const word of ['text', 'TEXT', 'txt', 'plaintext']) {
      expect(labelOf(word)).toBe('Plain text')
      expect(fileOf(word)).toBe('code.txt')
      expect(await paint(word, '\\section{x} plain words')).toBeNull()
    }
    expect(labelOf('tex')).toBe('LaTeX')
  })

  it('keeps a finished block, so drawing it again paints nothing', async () => {
    const text = 'let kept = true'
    await paint('js', text)
    const before = counted.paints
    await paint('js', text)
    expect(counted.paints).toBe(before)
  })
})

describe('Painter: when a block is painted', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const make = () => {
    const runs: string[] = []
    const shown: Painted[] = []
    const painter = new Painter(
      (painted) => shown.push(painted),
      async (_lang, text) => {
        runs.push(text)
        return [[text, '']] as const
      },
    )
    return { painter, runs, shown }
  }

  it('paints a streaming block at most once per wait, not once per piece of text', async () => {
    const { painter, runs } = make()
    painter.see(true)
    let text = ''
    // 200 pieces, one every 5 ms: a second of streaming.
    for (let i = 0; i < 200; i++) {
      text += `line ${i}\n`
      painter.want('ts', text, false)
      await vi.advanceTimersByTimeAsync(5)
    }
    expect(runs.length).toBeGreaterThan(0)
    expect(runs.length).toBeLessThanOrEqual(Math.ceil(1000 / STREAM_MS) + 1)
    // Each painting took the text as it was by then, not the first piece.
    expect(runs.at(-1)!.length).toBeGreaterThan(runs[0]!.length)
  })

  it('paints before the words show, and a long block less often', () => {
    // The reveal clock shows a word 100 ms after it arrived at the earliest.
    expect(streamWait(0)).toBeLessThan(100)
    expect(streamWait(40_000)).toBeGreaterThan(300)
    expect(streamWait(200_000)).toBe(400)
  })

  it('paints a block at once when its fence closes, and only once', async () => {
    const { painter, runs, shown } = make()
    painter.see(true)
    painter.want('ts', 'const a = 1', false)
    painter.want('ts', 'const a = 1\n', true)
    await vi.advanceTimersByTimeAsync(0)
    expect(runs).toEqual(['const a = 1\n'])
    expect(shown.at(-1)?.text).toBe('const a = 1\n')
    painter.want('ts', 'const a = 1\n', true)
    await vi.advanceTimersByTimeAsync(STREAM_MS * 3)
    expect(runs).toHaveLength(1)
  })

  it('waits until the block is in view, and stops when it goes', async () => {
    const { painter, runs } = make()
    painter.want('ts', 'const a = 1', true)
    await vi.advanceTimersByTimeAsync(STREAM_MS * 2)
    expect(runs).toHaveLength(0)
    painter.see(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(runs).toHaveLength(1)
    painter.dispose()
    painter.want('ts', 'const a = 2', true)
    await vi.advanceTimersByTimeAsync(STREAM_MS * 2)
    expect(runs).toHaveLength(1)
  })

  it('never paints a block with no language', async () => {
    const { painter, runs } = make()
    painter.see(true)
    painter.want('', 'plain', true)
    await vi.advanceTimersByTimeAsync(STREAM_MS * 2)
    expect(runs).toHaveLength(0)
  })
})

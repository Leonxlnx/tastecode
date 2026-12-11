import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Off macOS a shortcut reads as Settings > Keyboard shortcuts writes it: the keys apart
 * ("Ctrl G", "Ctrl Shift Tab"), not joined by a plus ("Ctrl+G"). The aria-keyshortcuts
 * values keep their plus, which is their syntax; they name the key "Control", not "Ctrl".
 */
const SRC = fileURLToPath(new URL('.', import.meta.url))

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : []
  })

const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('shortcut labels', () => {
  it('write Ctrl and its key apart, not joined by a plus', () => {
    const joined = sources(SRC).flatMap((file) =>
      withoutComments(readFileSync(file, 'utf8'))
        .split('\n')
        .filter((line) => /\bCtrl\+/.test(line))
        .map((line) => `${file.slice(SRC.length)}: ${line.trim()}`),
    )
    expect(joined).toEqual([])
  })
})

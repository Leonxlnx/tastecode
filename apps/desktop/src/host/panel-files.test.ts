import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readForView, writeText } from './panel'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'panel-files-'))
})
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))

const at = (name: string) => path.join(dir, name)
const open = async (name: string) => {
  const view = await readForView(at(name))
  if (view.kind !== 'text') throw new Error(`read as ${view.kind}`)
  return view
}

describe('a file that isn’t UTF-8', () => {
  // Every byte but NUL (which makes a file binary), in no encoding's order.
  const everyByte = Buffer.from(Array.from({ length: 255 }, (_, i) => i + 1))

  it('is read in Windows-1252 and saved in it, byte for byte', async () => {
    await writeFile(at('old.ini'), Buffer.from('Gr\u00fc\u00dfe=5\x80\r\n', 'latin1'))
    const view = await open('old.ini')
    expect(view.text).toBe('Gr\u00fc\u00dfe=5\u20ac\r\n')
    expect(view.encoding).toBe('windows-1252')
    const done = await writeText(at('old.ini'), `${view.text}x`, view.mtime, view.encoding)
    expect(done.ok).toBe(true)
    expect(await readFile(at('old.ini'))).toEqual(
      Buffer.from('Gr\u00fc\u00dfe=5\x80\r\nx', 'latin1'),
    )
  })

  it('keeps every byte, whatever encoding it really is in', async () => {
    await writeFile(at('any.txt'), everyByte)
    const view = await open('any.txt')
    await writeText(at('any.txt'), view.text, view.mtime, view.encoding)
    expect(await readFile(at('any.txt'))).toEqual(everyByte)
  })

  it('is not written with letters it can’t hold', async () => {
    await writeFile(at('old.txt'), Buffer.from('caf\xe9', 'latin1'))
    const view = await open('old.txt')
    const done = await writeText(
      at('old.txt'),
      `${view.text} \u0141\u00f3d\u017a`,
      view.mtime,
      view.encoding,
    )
    expect(done).toEqual({ ok: false, error: 'letters' })
    expect(await readFile(at('old.txt'))).toEqual(Buffer.from('caf\xe9', 'latin1'))
    // As UTF-8, chosen by the user, it is.
    expect((await writeText(at('old.txt'), 'caf\u00e9 \u0141', view.mtime)).ok).toBe(true)
    expect(await readFile(at('old.txt'), 'utf8')).toBe('caf\u00e9 \u0141')
  })
})

describe('a UTF-8 file', () => {
  it('keeps its byte order mark', async () => {
    const bytes = Buffer.from('\ufeffGr\u00fc\u00dfe\n', 'utf8')
    await writeFile(at('bom.csv'), bytes)
    const view = await open('bom.csv')
    expect(view.encoding).toBeUndefined()
    await writeText(at('bom.csv'), view.text, view.mtime, view.encoding)
    expect(await readFile(at('bom.csv'))).toEqual(bytes)
  })

  it('too long to show whole is still UTF-8 when the cut falls inside a letter', async () => {
    for (const [name, start] of [
      ['a.txt', 'x'],
      ['b.txt', 'xy'],
      ['c.txt', 'xyz'],
      ['d.txt', ''],
    ] as const) {
      await writeFile(at(name), start + '\u{1f600}'.repeat(120_000))
      const view = await open(name)
      expect(view.truncated).toBe(true)
      expect(view.encoding).toBeUndefined()
      expect(view.text).toBe(start + '\u{1f600}'.repeat(99_999 + (start ? 0 : 1)))
    }
  })
})

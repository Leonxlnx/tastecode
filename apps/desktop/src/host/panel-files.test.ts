import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Set: opening a file fails with this, or each read of it gives at most so many bytes. */
const opening = vi.hoisted(() => ({
  fails: undefined as string | undefined,
  most: undefined as number | undefined,
}))
/** Set: this name is a file of its own, as on a disk that tells upper case from lower. */
const apart = vi.hoisted(() => ({ name: undefined as string | undefined }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    lstat: async (...asked: Parameters<typeof real.lstat>) => {
      const info = await real.lstat(...asked)
      return apart.name && String(asked[0]).endsWith(apart.name)
        ? Object.assign(info, { ino: 0n })
        : info
    },
    open: async (...asked: Parameters<typeof real.open>) => {
      if (opening.fails) throw Object.assign(new Error(opening.fails), { code: opening.fails })
      const handle = await real.open(...asked)
      const { most } = opening
      if (most === undefined) return handle
      return {
        read: (room: Buffer, offset: number, length: number, position: number) =>
          handle.read(room, offset, Math.min(length, most), position),
        close: () => handle.close(),
      }
    },
  }
})
const { copyEntry, createEntry, readForView, renameEntry, writeText } = await import('./panel')

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'panel-files-'))
})
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))

const at = (name: string) => path.join(dir, name)
const open = async (name: string) => {
  const view = await readForView(at(name))
  if (view.kind !== 'text' || 'unchanged' in view) throw new Error(`read as ${view.kind}`)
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

it('reads a file to its end on a disk that gives it in pieces', async () => {
  await writeFile(at('far.md'), 'one two three')
  opening.most = 4
  try {
    expect((await open('far.md')).text).toBe('one two three')
  } finally {
    opening.most = undefined
  }
})

it('reads a file again only when it is another than the one the window has', async () => {
  await writeFile(at('a.md'), 'one')
  const { mtime, ...view } = await open('a.md')
  expect(view).toMatchObject({ text: 'one' })
  expect(await readForView(at('a.md'), mtime)).toEqual({
    kind: 'text',
    size: 3,
    mtime,
    unchanged: true,
  })
  expect(await readForView(at('a.md'), mtime! - 1)).toMatchObject({ text: 'one' })
})

describe('a file that can’t be read', () => {
  afterEach(() => {
    opening.fails = undefined
  })

  it('is gone only when it is', async () => {
    expect(await readForView(at('gone.md'))).toEqual({ kind: 'missing', size: 0 })
    await writeFile(at('held.md'), 'one')
    for (const [code, why] of [
      ['EBUSY', 'locked'],
      ['EACCES', 'denied'],
      ['EPERM', 'denied'],
      ['EIO', 'failed'],
    ] as const) {
      opening.fails = code
      expect(await readForView(at('held.md'))).toEqual({ kind: 'missing', size: 0, why })
    }
  })
})

const windows = process.platform === 'win32'

describe.runIf(windows)('a name Windows can’t keep', () => {
  const names = [
    'notes: today.md',
    '10:30.md',
    'a?.md',
    'end.',
    'end ',
    'NUL',
    'com1.txt',
    'sub/b|c.md',
  ]

  it.each(names)('%s makes no file, folder or copy', async (name) => {
    await writeFile(at('own.md'), 'own')
    expect(await createEntry(at(name), false)).toEqual({ ok: false, error: 'name' })
    expect(await createEntry(at(name), true)).toEqual({ ok: false, error: 'name' })
    expect(await copyEntry(at('own.md'), at(name))).toEqual({ ok: false, error: 'name' })
    expect(await renameEntry(at('own.md'), at(name))).toEqual({ ok: false, error: 'name' })
    expect(await readdir(dir)).toEqual(['own.md'])
  })
})

it('makes files and folders under ordinary names, in folders of their own too', async () => {
  for (const name of ['.gitignore', 'console.md', 'a b.md', 'new/deep/file.test.ts', 'com10.txt'])
    expect(await createEntry(at(name), false)).toEqual({ ok: true })
  expect((await stat(at('new/deep/file.test.ts'))).size).toBe(0)
})

describe('renaming to another case', () => {
  it('keeps the file on a disk that ignores case', async () => {
    await writeFile(at('readme.md'), 'one')
    expect(await renameEntry(at('readme.md'), at('README.md'))).toEqual({ ok: true })
    expect(await readdir(dir)).toEqual(['README.md'])
    expect(await readFile(at('README.md'), 'utf8')).toBe('one')
  })

  it('is refused where the new name is another file', async () => {
    await writeFile(at('readme.md'), 'one')
    await writeFile(at('README.md'), 'one')
    apart.name = 'README.md'
    try {
      expect(await renameEntry(at('readme.md'), at('README.md'))).toEqual({
        ok: false,
        error: 'exists',
      })
    } finally {
      apart.name = undefined
    }
    expect(await readdir(dir)).toContain('readme.md')
  })

  it('never writes over another file on a disk that tells case apart', async ({ skip }) => {
    await writeFile(at('readme.md'), 'one')
    await writeFile(at('README.md'), 'two')
    if ((await readdir(dir)).length < 2) skip('this disk ignores case')
    expect(await renameEntry(at('readme.md'), at('README.md'))).toEqual({
      ok: false,
      error: 'exists',
    })
    expect(await readFile(at('README.md'), 'utf8')).toBe('two')
  })
})

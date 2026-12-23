import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { markSeen, readSeen, seenPatch } from './seen-changes.js'
import { Store } from './store.js'

let root: string
let store: Store
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'seen-changes-')))
  store = new Store(':memory:')
  store.addThread({ id: 't1', projectPath: root, provider: 'codex', title: 'One' })
})
afterEach(() => {
  store.close()
  rmSync(root, { recursive: true, force: true })
})

const write = (file: string, text: string | Uint8Array) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}
const read = (paths: string[], began = 0, chat = 't1') =>
  readSeen(root, chat, paths, began, store.seenChanges)
const states = async (paths: string[], began = 0, chat = 't1') =>
  (await read(paths, began, chat)).map((one) => one.state)
/** Looks at these files as they are now. */
const look = async (...paths: string[]) => {
  const seen = (await read(paths)).map(({ path: file, id }) => ({ path: file, id }))
  return markSeen(root, 't1', seen, [], store.seenChanges)
}

describe('what the user has looked at', () => {
  it('is new until looked at, seen after, and new again once it changes', async () => {
    write('src/a.ts', 'one\ntwo\n')
    write('src/b.ts', 'b\n')
    expect(await states(['src/a.ts', 'src/b.ts'])).toEqual(['new', 'new'])
    await look('src/a.ts')
    expect(await states(['src/a.ts', 'src/b.ts'])).toEqual(['seen', 'new'])
    write('src/a.ts', 'one\nTWO\n')
    expect(await read(['src/a.ts'])).toMatchObject([{ state: 'again', since: true }])
    expect(await seenPatch(root, 't1', 'src/a.ts', store.seenChanges)).toBe(
      '@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n',
    )
    // Back as it was seen: nothing to look at.
    write('src/a.ts', 'one\ntwo\n')
    expect(await states(['src/a.ts'])).toEqual(['seen'])
  })

  it('names a file as git does', async () => {
    write('a.txt', 'héllo\r\n')
    const id = execFileSync('git', ['hash-object', '--no-filters', 'a.txt'], { cwd: root })
    expect((await read(['a.txt']))[0]!.id).toBe(id.toString().trim())
  })

  it('does not take a file for seen that changed after it was shown', async () => {
    write('a.ts', 'shown\n')
    const [shown] = await read(['a.ts'])
    write('a.ts', 'changed since\n')
    await markSeen(root, 't1', [{ path: 'a.ts', id: shown!.id }], [], store.seenChanges)
    expect(await states(['a.ts'])).toEqual(['new'])
  })

  it('counts what was there before the chat began as seen, unless told otherwise', async () => {
    write('old.ts', 'old\n')
    const began = Date.now() + 60_000
    expect(await states(['old.ts'], began)).toEqual(['seen'])
    await markSeen(root, 't1', [], ['old.ts'], store.seenChanges)
    expect(await states(['old.ts'], began)).toEqual(['new'])
  })

  it('does not trust a copied time: a file put here during the chat is new', async () => {
    write('copy.ts', 'copy\n')
    utimesSync(path.join(root, 'copy.ts'), new Date(1000), new Date(1000))
    expect(await states(['copy.ts'], Date.now() - 60_000)).toEqual(['new'])
  })

  it('knows a deleted file and one without text, and cannot say what is new in them', async () => {
    write('gone.ts', 'x\n')
    write('image.bin', new Uint8Array([1, 0, 2]))
    await look('gone.ts', 'image.bin')
    rmSync(path.join(root, 'gone.ts'))
    write('image.bin', new Uint8Array([1, 0, 3]))
    expect(await read(['gone.ts', 'image.bin'])).toMatchObject([
      { state: 'again', id: 'gone' },
      { state: 'again' },
    ])
    expect((await read(['gone.ts', 'image.bin'])).some((one) => one.since)).toBe(false)
    expect(await seenPatch(root, 't1', 'gone.ts', store.seenChanges)).toBeNull()
    expect(await seenPatch(root, 't1', 'image.bin', store.seenChanges)).toBeNull()
    await look('gone.ts')
    expect(await states(['gone.ts'])).toEqual(['seen'])
  })

  it('reads nothing outside the checkout, nor through a link', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'seen-outside-'))
    try {
      writeFileSync(path.join(outside, 'secret.txt'), 'secret\n')
      symlinkSync(outside, path.join(root, 'link'), 'junction')
      const up = path.relative(root, path.join(outside, 'secret.txt'))
      for (const file of ['link/secret.txt', up]) {
        const [one] = await read([file])
        expect(one!.id).not.toMatch(/^[0-9a-f]{40}$/)
        await look(file)
        expect(await seenPatch(root, 't1', file, store.seenChanges)).toBeNull()
      }
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('keeps every file of a large mark, and the texts of those changed last while they fit', async () => {
    const small = Array.from({ length: 600 }, (_, at) => `small/${at}.ts`)
    for (const file of small) write(file, file)
    // Text that hardly gets smaller: about six of these are what a chat keeps.
    const large = Array.from({ length: 16 }, (_, at) => `large/${at}.txt`)
    for (const [at, file] of large.entries()) {
      write(file, randomBytes(150 * 1024).toString('base64'))
      const changed = new Date(Date.now() + (at + 1) * 60_000)
      utimesSync(path.join(root, file), changed, changed)
    }
    await look(...small, ...large)
    expect(new Set(await states([...small, ...large]))).toEqual(new Set(['seen']))
    const kept = store.seenChanges.read('t1')
    const told = large.filter((file) => kept.get(file)?.since)
    expect(told.length).toBeGreaterThan(3)
    expect(told).toEqual(large.slice(-told.length))
    expect(small.some((file) => kept.get(file)?.since)).toBe(false)
  })

  it('puts back what a mark replaced, with what is new since the look before it', async () => {
    write('again.ts', 'one\n')
    write('new.ts', 'new\n')
    write('later.ts', 'one\n')
    await look('again.ts')
    write('again.ts', 'one\ntwo\n')
    const before = await read(['again.ts', 'new.ts'])
    expect(before).toMatchObject([{ state: 'again', since: true }, { state: 'new' }])
    const undo = await look('again.ts', 'new.ts', 'later.ts')
    expect(await states(['again.ts', 'new.ts', 'later.ts'])).toEqual(['seen', 'seen', 'seen'])
    // Marked once more meanwhile: that stands.
    write('later.ts', 'two\n')
    await look('later.ts')

    // Another chat's word for it does nothing.
    expect(store.seenChanges.undo('t2', undo)).toBe(false)
    expect(store.seenChanges.undo('t1', undo)).toBe(true)
    expect(await read(['again.ts', 'new.ts'])).toEqual(before)
    expect(await states(['later.ts'])).toEqual(['seen'])
    expect(await seenPatch(root, 't1', 'again.ts', store.seenChanges)).toBe(
      '@@ -1,1 +1,2 @@\n one\n+two\n',
    )
    expect(store.seenChanges.undo('t1', undo)).toBe(false)
  })

  it('is kept per chat, bounded, and goes with the chat', async () => {
    store.addThread({ id: 't2', projectPath: root, provider: 'codex', title: 'Two' })
    write('a.ts', 'a\n')
    await look('a.ts')
    expect(await states(['a.ts'], 0, 't2')).toEqual(['new'])
    const many = (from: number, length: number) =>
      Array.from({ length }, (_, at) => ({ path: `f${from + at}`, id: 'x' }))
    store.seenChanges.mark('t2', many(0, 1000), [], 1)
    store.seenChanges.mark('t2', many(1000, 5000), [], 2)
    expect(store.seenChanges.read('t2').size).toBe(5000)
    expect(store.seenChanges.read('t2').has('f1000')).toBe(true)
    store.deleteThread('t2')
    expect(store.seenChanges.read('t2').size).toBe(0)
    expect(await states(['a.ts'])).toEqual(['seen'])
  })
})

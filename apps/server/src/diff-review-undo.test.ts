import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  readSessionDiff,
  restoreRejectedFiles,
  reviewDiffFile,
  reviewDiffHunk,
  StaleRejectError,
  type RejectedFiles,
} from './diff-review.js'
import { gitRepositoryTemplate, removeTestFolder } from './git-fixture.test-support.js'
import { Store } from './store.js'

// Undoing one hunk or file in Changes, and putting that undo back (`restoreRejectedFiles`).

let repo: string
let store: Store

const numbered = (count: number, edits: Record<number, string> = {}, eol = '\n') =>
  Array.from({ length: count }, (_, i) => edits[i + 1] ?? `line ${i + 1}`).join(eol) + eol

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })

const template = gitRepositoryTemplate('harness-diff-undo-', {
  'three.txt': numbered(40),
  'crlf.txt': numbered(40, {}, '\r\n'),
  'open-end.txt': 'first\nsecond\nlast line',
  'gone.txt': 'deleted soon\nsecond line\n',
  'old-name.txt': numbered(20),
  'picture.bin': '\u0000\u0001\u0002\u0003',
})

const latin1 = (text: string) => Buffer.from(text, 'latin1')
const bytes = (file: string) => readFileSync(path.join(repo, file))

beforeAll(() => {
  template.build()
}, 30_000)
afterAll(() => template.dispose())

beforeEach(() => {
  repo = template.create()
  store = new Store(':memory:')
  store.addProject(repo)
  store.addThread({ id: 'chat', projectPath: repo, provider: 'codex', title: 'Undo' })
})

afterEach(() => {
  store.close()
  removeTestFolder(repo)
})

const read = (file: string) => readFileSync(path.join(repo, file), 'utf8')

/** Undoes hunk `index` of `file` and answers what puts it back. */
async function undoHunk(file: string, index: number): Promise<RejectedFiles> {
  const diff = await readSessionDiff(repo, 'chat', store)
  const entry = diff.files.find((one) => one.path === file)!
  let rejected: RejectedFiles | undefined
  await reviewDiffHunk(
    repo,
    'chat',
    diff.version,
    file,
    entry.hunks[index]!.id,
    'reject',
    store,
    (patch) => (rejected = patch),
  )
  return rejected!
}

async function undoFile(file: string): Promise<RejectedFiles> {
  const diff = await readSessionDiff(repo, 'chat', store)
  let rejected: RejectedFiles | undefined
  await reviewDiffFile(repo, 'chat', diff.version, file, 'reject', store, (patch) => {
    rejected = patch
  })
  return rejected!
}

describe('undoing one hunk in Changes, and putting it back', () => {
  it('undoes the second of three hunks, keeps the others, and puts it back', async () => {
    const edited = numbered(40, { 3: 'first edit', 20: 'second edit', 37: 'third edit' })
    writeFileSync(path.join(repo, 'three.txt'), edited)
    const before = await readSessionDiff(repo, 'chat', store)
    expect(before.files.find((one) => one.path === 'three.txt')?.hunks).toHaveLength(3)

    const rejected = await undoHunk('three.txt', 1)

    expect(read('three.txt')).toBe(numbered(40, { 3: 'first edit', 37: 'third edit' }))
    const after = await readSessionDiff(repo, 'chat', store)
    expect(after.files.find((one) => one.path === 'three.txt')?.hunks).toHaveLength(2)

    const back = await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(read('three.txt')).toBe(edited)
    const hunks = back.files.find((one) => one.path === 'three.txt')!.hunks
    expect(hunks).toHaveLength(3)
    // Put back, it is undecided again rather than shown as undone.
    expect(hunks.map((hunk) => hunk.decision)).toEqual([undefined, undefined, undefined])
  }, 30_000)

  it('gives a kept hunk its keep back when its undo is put back', async () => {
    writeFileSync(path.join(repo, 'three.txt'), numbered(40, { 20: 'kept, then undone' }))
    const diff = await readSessionDiff(repo, 'chat', store)
    const hunk = diff.files[0]!.hunks[0]!
    await reviewDiffHunk(repo, 'chat', diff.version, 'three.txt', hunk.id, 'accept', store)

    const rejected = await undoHunk('three.txt', 0)
    const back = await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(back.files[0]!.hunks[0]).toMatchObject({ id: hunk.id, decision: 'accept' })
  }, 30_000)

  it('refuses to put an undo back over lines changed since, and writes nothing', async () => {
    writeFileSync(path.join(repo, 'three.txt'), numbered(40, { 3: 'keep', 20: 'undo me' }))
    const rejected = await undoHunk('three.txt', 1)
    // Someone (the user, another chat) edits the same lines after the undo.
    const meanwhile = numbered(40, { 3: 'keep', 20: 'written meanwhile' })
    writeFileSync(path.join(repo, 'three.txt'), meanwhile)

    await expect(restoreRejectedFiles(repo, 'chat', rejected, store)).rejects.toBeInstanceOf(
      StaleRejectError,
    )
    expect(read('three.txt')).toBe(meanwhile)
  }, 30_000)

  it('refuses to put an undo back when a line next to it changed, and writes nothing', async () => {
    writeFileSync(path.join(repo, 'three.txt'), numbered(40, { 20: 'undo me' }))
    const rejected = await undoHunk('three.txt', 0)
    // Line 18 is one of the three unchanged lines Git kept around the hunk.
    const meanwhile = numbered(40, { 18: 'written meanwhile' })
    writeFileSync(path.join(repo, 'three.txt'), meanwhile)

    await expect(restoreRejectedFiles(repo, 'chat', rejected, store)).rejects.toBeInstanceOf(
      StaleRejectError,
    )
    expect(read('three.txt')).toBe(meanwhile)
  }, 30_000)

  it('puts an undo back when only lines far from it changed, where they now stand', async () => {
    writeFileSync(path.join(repo, 'three.txt'), numbered(40, { 20: 'undo me' }))
    const rejected = await undoHunk('three.txt', 0)
    // Two lines added near the top move the undone line down by two.
    const meanwhile = 'added one\nadded two\n' + numbered(40, { 2: 'edited far away' })
    writeFileSync(path.join(repo, 'three.txt'), meanwhile)

    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(read('three.txt')).toBe(
      'added one\nadded two\n' + numbered(40, { 2: 'edited far away', 20: 'undo me' }),
    )
  }, 30_000)

  it('puts back two undone hunks of one file in either order', async () => {
    const edited = numbered(40, { 5: 'first edit', 30: 'second edit' })
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      writeFileSync(path.join(repo, 'three.txt'), edited)
      const undos = [await undoHunk('three.txt', 0), await undoHunk('three.txt', 0)]
      expect(read('three.txt')).toBe(numbered(40))

      await restoreRejectedFiles(repo, 'chat', undos[order[0]!]!, store)
      expect(read('three.txt')).toBe(
        numbered(40, order[0] === 0 ? { 5: 'first edit' } : { 30: 'second edit' }),
      )
      await restoreRejectedFiles(repo, 'chat', undos[order[1]!]!, store)
      expect(read('three.txt'), `order ${order.join(',')}`).toBe(edited)
    }
  }, 60_000)

  it('puts back three undone hunks of one file in every order, line counts changing', async () => {
    // The first hunk adds two lines and the third removes one, so each undo moves the lines
    // of the hunks after it, and each putting back moves them again.
    const original = numbered(40)
    const edited = original
      .replace('line 5\n', 'line 5\nadded a\nadded b\n')
      .replace('line 20\n', 'line 20, edited\n')
      .replace('line 35\n', '')
    const edits = [
      (text: string) => text.replace('line 5\n', 'line 5\nadded a\nadded b\n'),
      (text: string) => text.replace('line 20\n', 'line 20, edited\n'),
      (text: string) => text.replace('line 35\n', ''),
    ]
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]
    for (const order of orders) {
      writeFileSync(path.join(repo, 'three.txt'), edited)
      // Undone top to bottom, so undo i took out edit i.
      const undos = [
        await undoHunk('three.txt', 0),
        await undoHunk('three.txt', 0),
        await undoHunk('three.txt', 0),
      ]
      expect(read('three.txt')).toBe(original)

      const back = new Set<number>()
      for (const index of order) {
        await restoreRejectedFiles(repo, 'chat', undos[index]!, store)
        back.add(index)
        const expected = edits.reduce(
          (text, edit, i) => (back.has(i) ? edit(text) : text),
          original,
        )
        expect(read('three.txt'), `order ${order.join(',')}`).toBe(expected)
      }
    }
    // Six orders of three undos and three put backs, each with a full read: on a loaded
    // Windows machine that took more than 120 s.
  }, 300_000)

  it('still refuses the older undo when its own lines changed after a later undo', async () => {
    writeFileSync(
      path.join(repo, 'three.txt'),
      numbered(40, { 5: 'first edit', 30: 'second edit' }),
    )
    const older = await undoHunk('three.txt', 0)
    const newer = await undoHunk('three.txt', 0)
    // A real change on the older undo's line, after both undos.
    const meanwhile = numbered(40, { 5: 'written meanwhile' })
    writeFileSync(path.join(repo, 'three.txt'), meanwhile)

    await expect(restoreRejectedFiles(repo, 'chat', older, store)).rejects.toBeInstanceOf(
      StaleRejectError,
    )
    expect(read('three.txt')).toBe(meanwhile)
    // The newer one's lines are untouched, so it still goes back.
    await restoreRejectedFiles(repo, 'chat', newer, store)
    expect(read('three.txt')).toBe(numbered(40, { 5: 'written meanwhile', 30: 'second edit' }))
  }, 30_000)

  it('keeps an LF file LF where Git would write CRLF (core.autocrlf true)', async () => {
    git('config', 'core.autocrlf', 'true')
    const edited = numbered(40, { 3: 'one', 20: 'two', 37: 'three' })
    writeFileSync(path.join(repo, 'three.txt'), edited)

    const rejected = await undoHunk('three.txt', 1)
    expect(read('three.txt')).toBe(numbered(40, { 3: 'one', 37: 'three' }))
    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(read('three.txt')).toBe(edited)
  }, 30_000)

  it('keeps a CRLF checkout CRLF when the repository keeps LF (core.autocrlf true)', async () => {
    git('config', 'core.autocrlf', 'true')
    const edited = numbered(40, { 3: 'one', 20: 'two', 37: 'three' }, '\r\n')
    writeFileSync(path.join(repo, 'three.txt'), edited)

    const rejected = await undoHunk('three.txt', 1)
    expect(read('three.txt')).toBe(numbered(40, { 3: 'one', 37: 'three' }, '\r\n'))
    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(read('three.txt')).toBe(edited)
  }, 30_000)

  it('undoes a hunk when nobody asks to put it back', async () => {
    writeFileSync(path.join(repo, 'three.txt'), numbered(40, { 20: 'undo me' }))
    const diff = await readSessionDiff(repo, 'chat', store)
    const hunk = diff.files[0]!.hunks[0]!

    // No listener: the reject still happens, nothing is read to keep.
    await reviewDiffHunk(repo, 'chat', diff.version, 'three.txt', hunk.id, 'reject', store)

    expect(read('three.txt')).toBe(numbered(40))
  }, 30_000)

  it('writes nothing outside the chat folder when the chat works in a subfolder', async () => {
    const nested = path.join(repo, 'app')
    mkdirSync(nested)
    writeFileSync(path.join(nested, 'inside.txt'), 'inside\n')
    git('add', '.')
    git('commit', '-qm', 'nested')
    writeFileSync(path.join(nested, 'inside.txt'), 'inside, edited\n')
    writeFileSync(path.join(repo, 'three.txt'), numbered(40, { 20: 'outside the chat folder' }))

    const diff = await readSessionDiff(nested, 'chat', store)
    expect(diff.files.map((one) => one.path)).toEqual(['app/inside.txt'])
    let rejected: RejectedFiles | undefined
    await reviewDiffFile(nested, 'chat', diff.version, 'app/inside.txt', 'reject', store, (r) => {
      rejected = r
    })
    expect(read('app/inside.txt')).toBe('inside\n')
    await restoreRejectedFiles(nested, 'chat', rejected!, store)

    expect(read('app/inside.txt')).toBe('inside, edited\n')
    expect(rejected!.files).toHaveLength(1)
    expect(path.basename(rejected!.files[0]!.path)).toBe('inside.txt')
    expect(read('three.txt')).toBe(numbered(40, { 20: 'outside the chat folder' }))
  }, 30_000)

  it('keeps CRLF line endings through an undo and its putting back', async () => {
    const edited = numbered(40, { 3: 'one', 20: 'two', 37: 'three' }, '\r\n')
    writeFileSync(path.join(repo, 'crlf.txt'), edited)

    const rejected = await undoHunk('crlf.txt', 1)
    expect(read('crlf.txt')).toBe(numbered(40, { 3: 'one', 37: 'three' }, '\r\n'))
    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(read('crlf.txt')).toBe(edited)
  }, 30_000)

  it('keeps a file without a final newline exactly as it was', async () => {
    writeFileSync(path.join(repo, 'open-end.txt'), 'first\nsecond\nchanged last line')

    const rejected = await undoHunk('open-end.txt', 0)
    expect(read('open-end.txt')).toBe('first\nsecond\nlast line')
    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(read('open-end.txt')).toBe('first\nsecond\nchanged last line')
  }, 30_000)

  it('undoes a new file as one hunk and puts it back', async () => {
    writeFileSync(path.join(repo, 'made.txt'), 'made by the agent\nsecond\n')
    const diff = await readSessionDiff(repo, 'chat', store)
    expect(diff.files.find((one) => one.path === 'made.txt')).toMatchObject({
      status: 'added',
      hunks: [expect.anything()],
    })

    const rejected = await undoHunk('made.txt', 0)
    expect(existsSync(path.join(repo, 'made.txt'))).toBe(false)
    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(read('made.txt')).toBe('made by the agent\nsecond\n')
  }, 30_000)

  it('undoes a deleted file as one hunk and deletes it again when put back', async () => {
    rmSync(path.join(repo, 'gone.txt'))
    const diff = await readSessionDiff(repo, 'chat', store)
    expect(diff.files.find((one) => one.path === 'gone.txt')).toMatchObject({
      status: 'deleted',
      hunks: [expect.anything()],
    })

    const rejected = await undoHunk('gone.txt', 0)
    expect(read('gone.txt')).toBe('deleted soon\nsecond line\n')
    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(existsSync(path.join(repo, 'gone.txt'))).toBe(false)
  }, 30_000)

  it('undoes a rename with its edit as one action and puts both back', async () => {
    renameSync(path.join(repo, 'old-name.txt'), path.join(repo, 'new-name.txt'))
    writeFileSync(path.join(repo, 'new-name.txt'), numbered(20, { 10: 'renamed edit' }))
    const diff = await readSessionDiff(repo, 'chat', store)
    expect(diff.files.find((one) => one.path === 'new-name.txt')).toMatchObject({
      status: 'renamed',
      previousPath: 'old-name.txt',
    })

    const rejected = await undoFile('new-name.txt')
    expect(read('old-name.txt')).toBe(numbered(20))
    expect(existsSync(path.join(repo, 'new-name.txt'))).toBe(false)
    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(existsSync(path.join(repo, 'old-name.txt'))).toBe(false)
    expect(read('new-name.txt')).toBe(numbered(20, { 10: 'renamed edit' }))
  }, 30_000)

  it('undoes a binary file whole, with no hunks, and puts it back', async () => {
    const changed = Buffer.from([0, 9, 9, 3, 0])
    writeFileSync(path.join(repo, 'picture.bin'), changed)
    const diff = await readSessionDiff(repo, 'chat', store)
    expect(diff.files.find((one) => one.path === 'picture.bin')).toMatchObject({
      binary: true,
      hunks: [],
    })

    const rejected = await undoFile('picture.bin')
    expect(readFileSync(path.join(repo, 'picture.bin'))).toEqual(Buffer.from([0, 1, 2, 3]))
    await restoreRejectedFiles(repo, 'chat', rejected, store)

    expect(readFileSync(path.join(repo, 'picture.bin'))).toEqual(changed)
  }, 30_000)

  it('undoes one of 300 hunks in a 20,000-line file and puts it back', async ({ annotate }) => {
    const big = (edits: Record<number, string>) => numbered(20_000, edits)
    writeFileSync(path.join(repo, 'big.txt'), big({}))
    git('add', 'big.txt')
    git('commit', '-qm', 'big')
    const edits: Record<number, string> = {}
    for (let hunk = 0; hunk < 300; hunk++) edits[hunk * 66 + 10] = `edit ${hunk}`
    writeFileSync(path.join(repo, 'big.txt'), big(edits))

    const started = performance.now()
    const diff = await readSessionDiff(repo, 'chat', store)
    const readMs = performance.now() - started
    const file = diff.files.find((one) => one.path === 'big.txt')!
    expect(file.hunks).toHaveLength(300)

    const rejectStarted = performance.now()
    const rejected = await undoHunk('big.txt', 150)
    const rejectMs = performance.now() - rejectStarted
    const { [150 * 66 + 10]: _undone, ...rest } = edits
    expect(read('big.txt')).toBe(big(rest))

    const restoreStarted = performance.now()
    await restoreRejectedFiles(repo, 'chat', rejected, store)
    const restoreMs = performance.now() - restoreStarted
    expect(read('big.txt')).toBe(big(edits))
    // Shown with the test's result (vitest annotations), so a slow runner's numbers are on record.
    await annotate(
      `20,000 lines, 300 hunks: read ${readMs.toFixed(0)} ms, ` +
        `undo one hunk ${rejectMs.toFixed(0)} ms (read again included), ` +
        `put back ${restoreMs.toFixed(0)} ms (read again included)`,
    )
  }, 60_000)
})

/** Whether this machine lets a test make symbolic links (Windows needs Developer Mode or the privilege). */
const canLink = (() => {
  const probe = path.join(tmpdir(), `harness-link-probe-${process.pid}`)
  try {
    rmSync(probe, { force: true })
    symlinkSync('nowhere', probe)
    rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
})()

describe('undo in a file that is not UTF-8', () => {
  const lines = (edits: Record<number, string> = {}) =>
    numbered(40, { 3: 'Gr\u00fc\u00dfe', 20: 'caf\u00e9 cr\u00e8me', ...edits }, '\r\n')
  beforeEach(() => {
    writeFileSync(path.join(repo, 'old.ini'), latin1(lines()))
    git('add', '.')
    git('commit', '-m', 'a Windows-1252 file')
  })

  it('brings back the bytes of a line rewritten as UTF-8, and puts them back', async () => {
    const rewritten = Buffer.concat([
      latin1(numbered(2, {}, '\r\n')),
      Buffer.from('Gr\u00fc\u00dfe\r\n', 'utf8'),
      latin1(lines().split('\r\n').slice(3).join('\r\n')),
    ])
    writeFileSync(path.join(repo, 'old.ini'), rewritten)
    const rejected = await undoHunk('old.ini', 0)
    expect(bytes('old.ini')).toEqual(latin1(lines()))
    await restoreRejectedFiles(repo, 'chat', rejected, store)
    expect(bytes('old.ini')).toEqual(rewritten)
  })

  it('brings back every letter of a file rewritten whole', async () => {
    writeFileSync(path.join(repo, 'old.ini'), lines({ 3: 'Gr\u00fc\u00dfe!' }), 'utf8')
    await undoFile('old.ini')
    expect(bytes('old.ini')).toEqual(latin1(lines()))
  })

  it('takes out a change beside such letters', async () => {
    writeFileSync(path.join(repo, 'old.ini'), latin1(lines({ 19: 'an edit', 21: '\u00e4nderung' })))
    const diff = await readSessionDiff(repo, 'chat', store)
    const shown = diff.files.find((one) => one.path === 'old.ini')!.hunks[0]!.lines
    expect(shown.map((line) => line.text)).toContain('\ufffdnderung\r')
    await undoHunk('old.ini', 0)
    expect(bytes('old.ini')).toEqual(latin1(lines()))
  })
})

describe('undo and put back never go through a symbolic link', () => {
  let outside: string
  beforeEach(() => {
    outside = `${repo}-shared`
    mkdirSync(outside, { recursive: true })
    git('config', 'core.symlinks', 'true')
  })
  afterEach(() => removeTestFolder(outside))

  // Skipped where links can't be made (Windows without the privilege); runs on macOS and Linux CI.
  it.skipIf(!canLink)(
    'gives no put back for a re-pointed link, and never writes the file it pointed to',
    async () => {
      writeFileSync(path.join(outside, 'a.json'), 'shared\n')
      writeFileSync(path.join(repo, 'b.json'), 'agent\n')
      symlinkSync(path.join(outside, 'a.json'), path.join(repo, 'cfg'))
      git('add', '-A')
      git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'link')
      // The agent points the link elsewhere.
      rmSync(path.join(repo, 'cfg'))
      symlinkSync('b.json', path.join(repo, 'cfg'))

      const rejected = await undoFile('cfg')
      // Were it kept, putting it back would write b.json's bytes through the link into a.json.
      if (rejected) await restoreRejectedFiles(repo, 'chat', rejected, store).catch(() => undefined)

      expect(rejected).toBeUndefined()
      expect(readlinkSync(path.join(repo, 'cfg'))).toBe(path.join(outside, 'a.json'))
      expect(readFileSync(path.join(outside, 'a.json'), 'utf8')).toBe('shared\n')
    },
    30_000,
  )

  it.skipIf(!canLink)(
    'refuses to put back into a folder that became a link since, and writes nothing',
    async () => {
      mkdirSync(path.join(repo, 'sub'))
      writeFileSync(path.join(repo, 'sub', 'x.txt'), numbered(10))
      git('add', '-A')
      git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'sub')
      writeFileSync(path.join(repo, 'sub', 'x.txt'), numbered(10, { 5: 'agent' }))
      const rejected = await undoHunk('sub/x.txt', 0)
      expect(rejected).toBeDefined()
      // Since the undo, the folder became a link to one outside with the same lines.
      writeFileSync(path.join(outside, 'x.txt'), numbered(10))
      rmSync(path.join(repo, 'sub'), { recursive: true })
      symlinkSync(outside, path.join(repo, 'sub'), 'junction')

      await expect(restoreRejectedFiles(repo, 'chat', rejected, store)).rejects.toBeInstanceOf(
        StaleRejectError,
      )
      expect(readFileSync(path.join(outside, 'x.txt'), 'utf8')).toBe(numbered(10))
    },
    30_000,
  )
})

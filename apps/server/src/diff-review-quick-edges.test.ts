import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionDiff } from '@harness/contracts'
import { gitRepositoryTemplate, removeTestFolder } from './git-fixture.test-support.js'
import { Store } from './store.js'

// The quick Keep, Undo and Put back where it can go wrong: lines that moved since the last read
// in a file that repeats itself, an index that hides edits, a read-back that fails after the
// write, line endings, a BOM, no final newline, unusual names, and a list read racing an action.

const snapshots = vi.hoisted(() => ({ count: 0 }))
vi.mock('./checkpoint.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./checkpoint.js')>()
  return {
    ...actual,
    takeSnapshot: (...args: Parameters<typeof actual.takeSnapshot>) => {
      snapshots.count += 1
      return actual.takeSnapshot(...args)
    },
  }
})

/** Makes reads of one file fail (EBUSY) after `allow` reads, `times` times. */
const busy = vi.hoisted(() => ({ file: '', allow: 0, times: 0, reads: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const readFile = (async (...args: Parameters<typeof actual.readFile>) => {
    const [file] = args
    // By either name: the server reads the checkout by its real path (macOS: /private/var).
    if (busy.file && typeof file === 'string' && sameFile(file, busy.file)) {
      busy.reads += 1
      if (busy.reads > busy.allow && busy.times > 0) {
        busy.times -= 1
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }
    }
    return actual.readFile(...args)
  }) as typeof actual.readFile
  return { ...actual, readFile, default: { ...actual, readFile } }
})

/** Two names of one file, links resolved (called by the mock above, during the tests). */
function sameFile(a: string, b: string): boolean {
  const real = (one: string) => {
    try {
      return realpathSync.native(one)
    } catch {
      return path.resolve(one)
    }
  }
  return real(a).toLowerCase() === real(b).toLowerCase()
}

const {
  readSessionDiff,
  restoreRejectedFiles,
  reviewDiffFile,
  reviewDiffHunk,
  StaleDiffSnapshotError,
  StaleRejectError,
} = await import('./diff-review.js')
type RejectedFiles = import('./diff-review.js').RejectedFiles

let repo: string
let store: Store
let tests = 0
let chat = ''

const template = gitRepositoryTemplate('harness-diff-edges-', { 'seed.txt': 'seed\n' })
beforeAll(() => template.build(), 30_000)
afterAll(() => template.dispose())

beforeEach(() => {
  repo = template.create()
  store = new Store(':memory:')
  store.addProject(repo)
  chat = `edges-${++tests}`
  store.addThread({ id: chat, projectPath: repo, provider: 'codex', title: 'Edges' })
  snapshots.count = 0
  Object.assign(busy, { file: '', allow: 0, times: 0, reads: 0 })
})

afterEach(() => {
  store.close()
  removeTestFolder(repo)
})

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
const write = (file: string, text: string | Buffer) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  writeFileSync(path.join(repo, file), text)
}
const bytes = (file: string) => readFileSync(path.join(repo, file))
const text = (file: string) => bytes(file).toString('utf8')
/** Commits `base` for `file`, then writes `edited` (the agent's change). */
function baseThenEdit(file: string, base: string | Buffer, edited: string | Buffer) {
  write(file, base)
  git('add', '-A')
  git('commit', '-q', '-m', 'base', '--no-verify')
  write(file, edited)
}
const hunksOf = (diff: SessionDiff, file: string) =>
  diff.files.find((one) => one.path === file)!.hunks
async function expectOnDisk(answer: SessionDiff) {
  const full = await readSessionDiff(repo, chat, store)
  expect(answer.files).toEqual(full.files)
}
const undo = (diff: SessionDiff, file: string, id: string, onReject?: (r: RejectedFiles) => void) =>
  reviewDiffHunk(repo, chat, diff.version, file, id, 'reject', store, onReject ?? (() => {}))

// Two identical blocks; the agent adds X after c in both.
const block = ['a', 'b', 'c', 'd', 'e', 'f']
const withX = ['a', 'b', 'c', 'X', 'd', 'e', 'f']
const twin = (first: string[], second: string[]) =>
  ['top', ...first, 'g1', 'g2', 'g3', ...second, 'end'].join('\n') + '\n'
const above = Array.from({ length: 8 }, (_, i) => `added above ${i + 1}`).join('\n') + '\n'

describe('lines that moved since the last read', () => {
  it('undoes the clicked copy of two identical blocks after lines were added above it', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    const diff = await readSessionDiff(repo, chat, store)
    expect(hunksOf(diff, 'twin.txt')).toHaveLength(2)
    write('twin.txt', above + twin(withX, withX))
    const second = hunksOf(diff, 'twin.txt')[1]!
    const answer = await undo(diff, 'twin.txt', second.id)
    expect(text('twin.txt')).toBe(above + twin(withX, block))
    await expectOnDisk(answer)
  })

  it('puts back the clicked copy of two identical blocks after lines were added above', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    let diff = await readSessionDiff(repo, chat, store)
    let second: RejectedFiles | undefined
    diff = await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[1]!.id, (r) => (second = r))
    diff = await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[0]!.id)
    expect(text('twin.txt')).toBe(twin(block, block))
    // Both blocks now read the same; lines added above move both away from where they stood.
    write('twin.txt', above + twin(block, block))
    const back = await restoreRejectedFiles(repo, chat, second!, store)
    expect(text('twin.txt')).toBe(above + twin(block, withX))
    await expectOnDisk(back)
  })

  it('writes nothing when the clicked copy can’t be told apart from another', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    let diff = await readSessionDiff(repo, chat, store)
    let second: RejectedFiles | undefined
    diff = await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[1]!.id, (r) => (second = r))
    diff = await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[0]!.id)
    // Lines added above AND below: nothing of the file is as the undo left it around both blocks.
    const changed = above + twin(block, block) + 'added below\n'
    write('twin.txt', changed)
    await expect(restoreRejectedFiles(repo, chat, second!, store)).rejects.toBeInstanceOf(
      StaleRejectError,
    )
    expect(text('twin.txt')).toBe(changed)
  })

  it('puts back the clicked copy when it still stands where it stood', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    let diff = await readSessionDiff(repo, chat, store)
    let second: RejectedFiles | undefined
    diff = await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[1]!.id, (r) => (second = r))
    diff = await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[0]!.id)
    const back = await restoreRejectedFiles(repo, chat, second!, store)
    expect(text('twin.txt')).toBe(twin(block, withX))
    await expectOnDisk(back)
  })

  it('refuses a whole-file undo, writing nothing, when the file changed since the read', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    const diff = await readSessionDiff(repo, chat, store)
    write('twin.txt', above + twin(withX, withX))
    await expect(
      reviewDiffFile(repo, chat, diff.version, 'twin.txt', 'reject', store, () => {}),
    ).rejects.toBeInstanceOf(StaleDiffSnapshotError)
    expect(text('twin.txt')).toBe(above + twin(withX, withX))
  })

  it('undoes a whole file quickly when it is as the window showed it', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    const diff = await readSessionDiff(repo, chat, store)
    snapshots.count = 0
    const answer = await reviewDiffFile(
      repo,
      chat,
      diff.version,
      'twin.txt',
      'reject',
      store,
      () => {},
    )
    expect(snapshots.count).toBe(0)
    expect(text('twin.txt')).toBe(twin(block, block))
    await expectOnDisk(answer)
  })
})

describe('an index that hides edits', () => {
  it('takes the full way when a file is marked assume-unchanged', async () => {
    write('hidden.txt', 'one\n')
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    git('update-index', '--assume-unchanged', 'hidden.txt')
    write('hidden.txt', 'one\ntwo\n')
    const diff = await readSessionDiff(repo, chat, store)
    snapshots.count = 0
    const answer = await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[0]!.id)
    expect(snapshots.count).toBeGreaterThan(0)
    expect(text('twin.txt')).toBe(twin(block, withX))
    await expectOnDisk(answer)
  })
})

describe('a read-back that fails after the write', () => {
  it('records the undo and answers the disk when the file can’t be read back, with no Put back', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    const diff = await readSessionDiff(repo, chat, store)
    // Two reads before the write (the position check, the bytes to put back), then all fail.
    Object.assign(busy, { file: path.resolve(repo, 'twin.txt'), allow: 2, times: 99 })
    let rejected: RejectedFiles | undefined
    const answer = await undo(
      diff,
      'twin.txt',
      hunksOf(diff, 'twin.txt')[0]!.id,
      (r) => (rejected = r),
    )
    busy.file = ''
    expect(text('twin.txt')).toBe(twin(block, withX))
    expect(rejected).toBeUndefined()
    expect(hunksOf(answer, 'twin.txt')).toHaveLength(1)
    await expectOnDisk(answer)
  })

  it('reads back again when the first read-back fails, and keeps the Put back', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    const diff = await readSessionDiff(repo, chat, store)
    Object.assign(busy, { file: path.resolve(repo, 'twin.txt'), allow: 2, times: 1 })
    let rejected: RejectedFiles | undefined
    await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[0]!.id, (r) => (rejected = r))
    busy.file = ''
    expect(rejected).toBeDefined()
    await restoreRejectedFiles(repo, chat, rejected!, store)
    expect(text('twin.txt')).toBe(twin(withX, withX))
  })
})

describe('what a file holds and how it is named', () => {
  const lines = (count: number, edits: Record<number, string>, eol: (i: number) => string) =>
    Array.from({ length: count }, (_, i) => `${edits[i + 1] ?? `line ${i + 1}`}${eol(i + 1)}`).join(
      '',
    )

  const cases: Array<{
    name: string
    file: string
    base: string | Buffer
    edited: string | Buffer
    undone: string | Buffer
  }> = [
    {
      name: 'CRLF endings',
      file: 'crlf.txt',
      base: lines(30, {}, () => '\r\n'),
      edited: lines(30, { 4: 'edit a', 25: 'edit b' }, () => '\r\n'),
      undone: lines(30, { 25: 'edit b' }, () => '\r\n'),
    },
    {
      name: 'mixed endings',
      file: 'mixed.txt',
      base: lines(30, {}, (i) => (i % 2 ? '\r\n' : '\n')),
      edited: lines(30, { 4: 'edit a', 25: 'edit b' }, (i) => (i % 2 ? '\r\n' : '\n')),
      undone: lines(30, { 25: 'edit b' }, (i) => (i % 2 ? '\r\n' : '\n')),
    },
    {
      name: 'a BOM',
      file: 'bom.txt',
      base: '﻿' + lines(30, {}, () => '\n'),
      edited: '﻿' + lines(30, { 2: 'edit a', 25: 'edit b' }, () => '\n'),
      undone: '﻿' + lines(30, { 25: 'edit b' }, () => '\n'),
    },
    {
      name: 'no final newline',
      file: 'open.txt',
      base: lines(30, {}, (i) => (i === 30 ? '' : '\n')),
      edited: lines(30, { 4: 'edit a', 30: 'edit end' }, (i) => (i === 30 ? '' : '\n')),
      undone: lines(30, { 4: 'edit a' }, (i) => (i === 30 ? '' : '\n')),
    },
    {
      name: 'an unusual name',
      file: 'dir with space/-dash ü.txt',
      base: lines(30, {}, () => '\n'),
      edited: lines(30, { 4: 'edit a', 25: 'edit b' }, () => '\n'),
      undone: lines(30, { 25: 'edit b' }, () => '\n'),
    },
  ]
  for (const one of cases) {
    it(`undoes one hunk and puts it back in a file with ${one.name}, with no snapshot`, async () => {
      baseThenEdit(one.file, one.base, one.edited)
      const diff = await readSessionDiff(repo, chat, store)
      const hunks = hunksOf(diff, one.file)
      expect(hunks).toHaveLength(2)
      snapshots.count = 0
      // The second hunk for the file without a final newline, the first for the others.
      const which = one.file === 'open.txt' ? 1 : 0
      let rejected: RejectedFiles | undefined
      const answer = await undo(diff, one.file, hunks[which]!.id, (r) => (rejected = r))
      expect(bytes(one.file).equals(Buffer.from(one.undone))).toBe(true)
      const back = await restoreRejectedFiles(repo, chat, rejected!, store)
      expect(snapshots.count).toBe(0)
      expect(bytes(one.file).equals(Buffer.from(one.edited))).toBe(true)
      await expectOnDisk(back)
      void answer
    })
  }
})

describe('a list read racing an action', () => {
  it('keeps the action’s answer when a list read begun before it ends after it', async () => {
    baseThenEdit('twin.txt', twin(block, block), twin(withX, withX))
    const diff = await readSessionDiff(repo, chat, store)
    const racing = readSessionDiff(repo, chat, store)
    const answer = await undo(diff, 'twin.txt', hunksOf(diff, 'twin.txt')[1]!.id)
    await racing
    snapshots.count = 0
    const next = await undo(answer, 'twin.txt', hunksOf(answer, 'twin.txt')[0]!.id)
    expect(snapshots.count).toBe(0)
    expect(text('twin.txt')).toBe(twin(block, block))
    await expectOnDisk(next)
  })
})

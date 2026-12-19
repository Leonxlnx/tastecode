import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionDiff } from '@harness/contracts'
import { gitRepositoryTemplate, removeTestFolder } from './git-fixture.test-support.js'
import { Store } from './store.js'

// Keep, Undo and Put back in Changes answer from the last read and one file read again, without
// a snapshot of the whole folder, and the answer is what a full read of the disk says.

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

const {
  readSessionDiff,
  restoreRejectedFiles,
  reviewDiffFile,
  reviewDiffHunk,
  StaleDiffSnapshotError,
} = await import('./diff-review.js')
type RejectedFiles = import('./diff-review.js').RejectedFiles

let repo: string
let store: Store

const numbered = (count: number, edits: Record<number, string> = {}) =>
  Array.from({ length: count }, (_, i) => edits[i + 1] ?? `line ${i + 1}`).join('\n') + '\n'
const THREE = { 3: 'edit one', 20: 'edit two', 37: 'edit three' }

const template = gitRepositoryTemplate('harness-diff-quick-', {
  'three.txt': numbered(40),
  'other.txt': numbered(20),
})

beforeAll(() => template.build(), 30_000)
afterAll(() => template.dispose())

beforeEach(() => {
  repo = template.create()
  store = new Store(':memory:')
  store.addProject(repo)
  // A thread id per test: the last read is kept per chat.
  store.addThread({ id: chat(), projectPath: repo, provider: 'codex', title: 'Quick' })
  writeFileSync(path.join(repo, 'three.txt'), numbered(40, THREE))
  writeFileSync(path.join(repo, 'other.txt'), numbered(20, { 10: 'other edit' }))
  snapshots.count = 0
})

afterEach(() => {
  store.close()
  removeTestFolder(repo)
})

let tests = 0
let current = ''
function chat(): string {
  current = `quick-${++tests}`
  return current
}

const read = (file: string) => readFileSync(path.join(repo, file), 'utf8')
const files = (diff: SessionDiff) => diff.files

/** The answer is what a full read of the disk says (its version aside). */
async function expectOnDisk(answer: SessionDiff) {
  const full = await readSessionDiff(repo, current, store)
  expect(files(answer)).toEqual(files(full))
}

describe('quick review on the last read', () => {
  it('undoes one hunk with no snapshot and answers the disk', async () => {
    const diff = await readSessionDiff(repo, current, store)
    snapshots.count = 0
    const hunk = diff.files.find((one) => one.path === 'three.txt')!.hunks[0]!
    let rejected: RejectedFiles | undefined
    const answer = await reviewDiffHunk(
      repo,
      current,
      diff.version,
      'three.txt',
      hunk.id,
      'reject',
      store,
      (one) => (rejected = one),
    )
    expect(snapshots.count).toBe(0)
    expect(read('three.txt')).toBe(numbered(40, { 20: 'edit two', 37: 'edit three' }))
    expect(rejected).toBeDefined()
    await expectOnDisk(answer)
  })

  it('takes the next action on the answer, also with no snapshot', async () => {
    const diff = await readSessionDiff(repo, current, store)
    snapshots.count = 0
    let known: SessionDiff = diff
    for (const text of ['edit one', 'edit two']) {
      const hunks = known.files.find((one) => one.path === 'three.txt')!.hunks
      const hunk = hunks.find((one) => one.lines.some((line) => line.text === text))!
      known = await reviewDiffHunk(
        repo,
        current,
        known.version,
        'three.txt',
        hunk.id,
        'reject',
        store,
        () => {},
      )
    }
    expect(snapshots.count).toBe(0)
    expect(read('three.txt')).toBe(numbered(40, { 37: 'edit three' }))
    await expectOnDisk(known)
  })

  it('keeps a hunk and a file with no snapshot', async () => {
    const diff = await readSessionDiff(repo, current, store)
    snapshots.count = 0
    const hunk = diff.files.find((one) => one.path === 'three.txt')!.hunks[1]!
    const kept = await reviewDiffHunk(
      repo,
      current,
      diff.version,
      'three.txt',
      hunk.id,
      'accept',
      store,
    )
    const file = await reviewDiffFile(repo, current, kept.version, 'other.txt', 'accept', store)
    expect(snapshots.count).toBe(0)
    expect(file.files.find((one) => one.path === 'three.txt')!.hunks[1]!.decision).toBe('accept')
    expect(file.files.find((one) => one.path === 'other.txt')!.decision).toBe('accept')
    await expectOnDisk(file)
  })

  it('undoes a whole file and puts it back with no snapshot', async () => {
    const diff = await readSessionDiff(repo, current, store)
    snapshots.count = 0
    let rejected: RejectedFiles | undefined
    const undone = await reviewDiffFile(
      repo,
      current,
      diff.version,
      'other.txt',
      'reject',
      store,
      (one) => (rejected = one),
    )
    expect(undone.files.some((one) => one.path === 'other.txt')).toBe(false)
    expect(read('other.txt')).toBe(numbered(20))
    const back = await restoreRejectedFiles(repo, current, rejected!, store)
    expect(snapshots.count).toBe(0)
    expect(read('other.txt')).toBe(numbered(20, { 10: 'other edit' }))
    await expectOnDisk(back)
  })

  it('puts back one hunk of several with no snapshot', async () => {
    const diff = await readSessionDiff(repo, current, store)
    snapshots.count = 0
    let rejected: RejectedFiles | undefined
    const hunk = diff.files.find((one) => one.path === 'three.txt')!.hunks[2]!
    await reviewDiffHunk(
      repo,
      current,
      diff.version,
      'three.txt',
      hunk.id,
      'reject',
      store,
      (one) => (rejected = one),
    )
    const back = await restoreRejectedFiles(repo, current, rejected!, store)
    expect(snapshots.count).toBe(0)
    expect(read('three.txt')).toBe(numbered(40, THREE))
    await expectOnDisk(back)
  })

  it('undoes the hunk on screen when another line of the file changed outside since the read', async () => {
    const diff = await readSessionDiff(repo, current, store)
    writeFileSync(path.join(repo, 'three.txt'), numbered(40, { ...THREE, 28: 'outside' }))
    const hunk = diff.files.find((one) => one.path === 'three.txt')!.hunks[0]!
    const answer = await reviewDiffHunk(
      repo,
      current,
      diff.version,
      'three.txt',
      hunk.id,
      'reject',
      store,
      () => {},
    )
    expect(read('three.txt')).toBe(
      numbered(40, { 20: 'edit two', 28: 'outside', 37: 'edit three' }),
    )
    await expectOnDisk(answer)
  })

  it('writes nothing and refuses when the hunk’s own lines changed outside since the read', async () => {
    const diff = await readSessionDiff(repo, current, store)
    const changed = numbered(40, { ...THREE, 3: 'edit one, changed outside' })
    writeFileSync(path.join(repo, 'three.txt'), changed)
    const hunk = diff.files.find((one) => one.path === 'three.txt')!.hunks[0]!
    await expect(
      reviewDiffHunk(repo, current, diff.version, 'three.txt', hunk.id, 'reject', store, () => {}),
    ).rejects.toBeInstanceOf(StaleDiffSnapshotError)
    expect(read('three.txt')).toBe(changed)
  })

  it('does not keep a hunk whose lines changed outside since the read', async () => {
    const diff = await readSessionDiff(repo, current, store)
    writeFileSync(
      path.join(repo, 'three.txt'),
      numbered(40, { ...THREE, 20: 'edit two, changed outside' }),
    )
    const hunk = diff.files.find((one) => one.path === 'three.txt')!.hunks[1]!
    await expect(
      reviewDiffHunk(repo, current, diff.version, 'three.txt', hunk.id, 'accept', store),
    ).rejects.toBeInstanceOf(StaleDiffSnapshotError)
    const full = await readSessionDiff(repo, current, store)
    expect(full.files.flatMap((one) => one.hunks).some((one) => one.decision)).toBe(false)
  })

  it('finds HEAD in packed-refs too', async () => {
    execFileSync('git', ['pack-refs', '--all'], { cwd: repo, windowsHide: true })
    const diff = await readSessionDiff(repo, current, store)
    snapshots.count = 0
    const hunk = diff.files.find((one) => one.path === 'three.txt')!.hunks[0]!
    const answer = await reviewDiffHunk(
      repo,
      current,
      diff.version,
      'three.txt',
      hunk.id,
      'reject',
      store,
      () => {},
    )
    expect(snapshots.count).toBe(0)
    await expectOnDisk(answer)
  })

  it('takes the full way once HEAD moved since the read', async () => {
    const diff = await readSessionDiff(repo, current, store)
    execFileSync('git', ['commit', '-q', '-am', 'moved', '--no-verify'], {
      cwd: repo,
      windowsHide: true,
    })
    writeFileSync(path.join(repo, 'three.txt'), numbered(40, { ...THREE, 9: 'after the commit' }))
    snapshots.count = 0
    const hunk = diff.files.find((one) => one.path === 'three.txt')!.hunks[0]!
    await expect(
      reviewDiffHunk(repo, current, diff.version, 'three.txt', hunk.id, 'reject', store, () => {}),
    ).rejects.toBeInstanceOf(StaleDiffSnapshotError)
    expect(snapshots.count).toBeGreaterThan(0)
    expect(read('three.txt')).toBe(numbered(40, { ...THREE, 9: 'after the commit' }))
  })

  it('acts on an answer the window got before a later read of the whole list', async () => {
    const diff = await readSessionDiff(repo, current, store)
    const first = diff.files.find((one) => one.path === 'three.txt')!.hunks[0]!
    const answer = await reviewDiffHunk(
      repo,
      current,
      diff.version,
      'three.txt',
      first.id,
      'reject',
      store,
      () => {},
    )
    // The window reads the whole list in the background while the next click is on its way.
    await readSessionDiff(repo, current, store)
    snapshots.count = 0
    const second = answer.files.find((one) => one.path === 'three.txt')!.hunks[0]!
    const next = await reviewDiffHunk(
      repo,
      current,
      answer.version,
      'three.txt',
      second.id,
      'reject',
      store,
      () => {},
    )
    expect(snapshots.count).toBe(0)
    expect(read('three.txt')).toBe(numbered(40, { 37: 'edit three' }))
    await expectOnDisk(next)
  })
})

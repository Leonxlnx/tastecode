import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearSnapshotRefs } from './checkpoint.js'
import {
  readSessionDiff,
  restoreRejectedFiles,
  reviewDiffFile,
  reviewDiffHunk,
  type RejectedFiles,
} from './diff-review.js'
import { Store } from './store.js'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })

describe('S002: Undo in Changes keeps Git index in sync and Put back restores index', () => {
  let root: string
  let repo: string
  let store: Store

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'harness-diff-staged-'))
    repo = path.join(root, 'repo')
    mkdirSync(repo)
    git(repo, 'init', '-q')
    git(repo, 'config', 'user.email', 'test@example.com')
    git(repo, 'config', 'user.name', 'Test User')
    writeFileSync(
      path.join(repo, 'app.txt'),
      ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', ''].join(
        '\n',
      ),
    )
    writeFileSync(path.join(repo, 'old.txt'), 'old content\nline 2\nline 3\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'init')

    store = new Store(path.join(root, 'store.db'))
    store.addThread({ id: 't1', projectPath: repo, provider: 'codex', title: 'test' })
  })

  afterEach(async () => {
    store.close()
    await clearSnapshotRefs(repo).catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  })

  it('unstages a rejected modified file so git commit does not commit rejected code, and Put back restores staging', async () => {
    writeFileSync(
      path.join(repo, 'app.txt'),
      ['ONE', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', ''].join(
        '\n',
      ),
    )
    // Simulate failed pre-commit hook after `git add --all`.
    git(repo, 'add', '--all')
    expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('app.txt')

    const before = await readSessionDiff(repo, 't1', store)
    let rejected: RejectedFiles | undefined
    const after = await reviewDiffFile(
      repo,
      't1',
      before.version,
      'app.txt',
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    expect(after.files).toEqual([])
    expect(git(repo, 'status', '--porcelain')).toBe('')
    expect(git(repo, 'diff', '--cached')).toBe('')
    expect(rejected?.index).toBeDefined()

    // Put back restores both disk and the exact staged index blob.
    const restored = await restoreRejectedFiles(repo, 't1', rejected!, store)
    expect(restored.files.map((f) => f.path)).toEqual(['app.txt'])
    expect(readFileSync(path.join(repo, 'app.txt'), 'utf8')).toContain('ONE\n')
    expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('app.txt')
    expect(git(repo, 'status', '--porcelain').trim()).toBe('M  app.txt')
  })

  it('removes a rejected staged new file from the index (no AD ghost row) and Put back restores it', async () => {
    writeFileSync(path.join(repo, 'added.txt'), 'brand new\n')
    git(repo, 'add', '--all')

    const before = await readSessionDiff(repo, 't1', store)
    let rejected: RejectedFiles | undefined
    await reviewDiffFile(
      repo,
      't1',
      before.version,
      'added.txt',
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    expect(existsSync(path.join(repo, 'added.txt'))).toBe(false)
    expect(git(repo, 'status', '--porcelain')).toBe('')
    expect(git(repo, 'diff', '--cached')).toBe('')

    await restoreRejectedFiles(repo, 't1', rejected!, store)
    expect(readFileSync(path.join(repo, 'added.txt'), 'utf8')).toBe('brand new\n')
    expect(git(repo, 'status', '--porcelain').trim()).toBe('A  added.txt')
  })

  it('preserves staged-only content when rejecting an added file whose working tree diverged (Finding 4 E1)', async () => {
    writeFileSync(path.join(repo, 'new.ts'), 'STAGED_ONLY_V1\n')
    git(repo, 'add', 'new.ts')
    writeFileSync(path.join(repo, 'new.ts'), 'WORKING_TREE_V2\n')

    const before = await readSessionDiff(repo, 't1', store)
    let rejected: RejectedFiles | undefined
    await reviewDiffFile(
      repo,
      't1',
      before.version,
      'new.ts',
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    // Disk file is removed, but staged-only V1 remains safely in the index.
    expect(existsSync(path.join(repo, 'new.ts'))).toBe(false)
    expect(git(repo, 'show', ':new.ts')).toBe('STAGED_ONLY_V1\n')
    expect(rejected?.index).toBeUndefined()

    // Put back restores the working tree V2 while keeping staged V1 untouched.
    await restoreRejectedFiles(repo, 't1', rejected!, store)
    expect(readFileSync(path.join(repo, 'new.ts'), 'utf8')).toBe('WORKING_TREE_V2\n')
    expect(git(repo, 'show', ':new.ts')).toBe('STAGED_ONLY_V1\n')
  })

  it('preserves staged-only edits when rejecting a staged rename whose working tree diverged (Finding 4 E2)', async () => {
    const base = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
    writeFileSync(path.join(repo, 'old-rename.ts'), base)
    git(repo, 'add', 'old-rename.ts')
    git(repo, 'commit', '-q', '-m', 'add old-rename.ts')

    git(repo, 'mv', 'old-rename.ts', 'renamed.ts')
    writeFileSync(path.join(repo, 'renamed.ts'), `${base}STAGED_ONLY_V1\n`)
    git(repo, 'add', 'renamed.ts')
    writeFileSync(path.join(repo, 'renamed.ts'), `${base}STAGED_ONLY_V1\nWORKING_V2\n`)

    const before = await readSessionDiff(repo, 't1', store)
    let rejected: RejectedFiles | undefined
    await reviewDiffFile(
      repo,
      't1',
      before.version,
      'renamed.ts',
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    // Working tree reverted to old-rename.ts, while staged-only V1 in :renamed.ts is preserved.
    expect(existsSync(path.join(repo, 'renamed.ts'))).toBe(false)
    expect(readFileSync(path.join(repo, 'old-rename.ts'), 'utf8')).toBe(base)
    expect(git(repo, 'show', ':renamed.ts')).toBe(`${base}STAGED_ONLY_V1\n`)
    expect(rejected?.index).toBeUndefined()

    await restoreRejectedFiles(repo, 't1', rejected!, store)
    expect(readFileSync(path.join(repo, 'renamed.ts'), 'utf8')).toBe(
      `${base}STAGED_ONLY_V1\nWORKING_V2\n`,
    )
    expect(git(repo, 'show', ':renamed.ts')).toBe(`${base}STAGED_ONLY_V1\n`)
  })

  it('never reverts a different staged block in the index when unstaged lines shift a repeated hunk (Finding 4 E3)', async () => {
    const block = [
      '  // ctx 1',
      '  // ctx 2',
      '  // ctx 3',
      '  const v = 1',
      '  // ctx 4',
      '  // ctx 5',
      '  // ctx 6',
    ]
    const headLines = [
      'header 1',
      'header 2',
      'header 3',
      'function one() {',
      ...block,
      '}',
      'sep 1',
      'sep 2',
      'sep 3',
      'function two() {',
      ...block,
      '}',
      'footer 1',
      'footer 2',
      'footer 3',
    ]
    writeFileSync(path.join(repo, 'dup.ts'), `${headLines.join('\n')}\n`)
    git(repo, 'add', 'dup.ts')
    git(repo, 'commit', '-q', '-m', 'add dup.ts')

    // Stage an edit in function two() only.
    const stagedLines = [...headLines]
    const twoIdx = headLines.indexOf('function two() {') + 4
    stagedLines[twoIdx] = '  const v = 2'
    writeFileSync(path.join(repo, 'dup.ts'), `${stagedLines.join('\n')}\n`)
    git(repo, 'add', 'dup.ts')

    // Working tree inserts lines at top so function one() sits at function two()'s old line number.
    const oneIdx = headLines.indexOf('function one() {') + 4
    const workingLines = [
      ...Array.from({ length: twoIdx - oneIdx }, (_, i) => `// added ${i}`),
      ...headLines,
    ]
    workingLines[twoIdx] = '  const v = 2'
    writeFileSync(path.join(repo, 'dup.ts'), `${workingLines.join('\n')}\n`)

    const diff = await readSessionDiff(repo, 't1', store)
    const file = diff.files.find((f) => f.path === 'dup.ts')!
    const fnOneHunk = file.hunks.find((h) => h.lines.some((l) => l.text.includes('const v = 2')))!
    await reviewDiffHunk(repo, 't1', diff.version, 'dup.ts', fnOneHunk.id, 'reject', store)

    // Function one() is reverted on disk, while staged function two() stays intact in the index.
    expect(readFileSync(path.join(repo, 'dup.ts'), 'utf8')).not.toContain('const v = 2')
    expect(git(repo, 'show', ':dup.ts')).toBe(`${stagedLines.join('\n')}\n`)
  })

  it('never fuzzily slides to another identical staged block even without line-number shifts', async () => {
    const block = [
      '  // c1',
      '  // c2',
      '  // c3',
      '  const x = 1',
      '  // c4',
      '  // c5',
      '  // c6',
    ]
    const headLines = [
      'function a() {',
      ...block,
      '}',
      'mid 1',
      'mid 2',
      'mid 3',
      'function b() {',
      ...block,
      '}',
    ]
    writeFileSync(path.join(repo, 'same.ts'), `${headLines.join('\n')}\n`)
    git(repo, 'add', 'same.ts')
    git(repo, 'commit', '-q', '-m', 'add same.ts')

    const bIdx = headLines.indexOf('function b() {') + 4
    const staged = [...headLines]
    staged[bIdx] = '  const x = 2'
    writeFileSync(path.join(repo, 'same.ts'), `${staged.join('\n')}\n`)
    git(repo, 'add', 'same.ts')

    const aIdx = headLines.indexOf('function a() {') + 4
    const working = [...headLines]
    working[aIdx] = '  const x = 2'
    writeFileSync(path.join(repo, 'same.ts'), `${working.join('\n')}\n`)

    const diff = await readSessionDiff(repo, 't1', store)
    const file = diff.files.find((f) => f.path === 'same.ts')!
    await reviewDiffHunk(repo, 't1', diff.version, 'same.ts', file.hunks[0]!.id, 'reject', store)

    expect(readFileSync(path.join(repo, 'same.ts'), 'utf8')).toBe(`${headLines.join('\n')}\n`)
    expect(git(repo, 'show', ':same.ts')).toBe(`${staged.join('\n')}\n`)
  })

  it('preserves staged-only hunks on whole-file reject of a modified file while unstaging matching hunks', async () => {
    // Stage edits at lines 1 and 10.
    writeFileSync(
      path.join(repo, 'app.txt'),
      [
        'STAGED-ONE',
        'two',
        'three',
        'four',
        'five',
        'six',
        'seven',
        'eight',
        'nine',
        'STAGED-ONLY-TEN',
        '',
      ].join('\n'),
    )
    git(repo, 'add', 'app.txt')
    // Disk keeps STAGED-ONE, reverts line 10 to HEAD, and adds an unstaged edit at line 5.
    writeFileSync(
      path.join(repo, 'app.txt'),
      [
        'STAGED-ONE',
        'two',
        'three',
        'four',
        'UNSTAGED-FIVE',
        'six',
        'seven',
        'eight',
        'nine',
        'ten',
        '',
      ].join('\n'),
    )

    const diff = await readSessionDiff(repo, 't1', store)
    let rejected: RejectedFiles | undefined
    await reviewDiffFile(
      repo,
      't1',
      diff.version,
      'app.txt',
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    // Disk is back to HEAD; index unstaged STAGED-ONE but preserved STAGED-ONLY-TEN.
    expect(readFileSync(path.join(repo, 'app.txt'), 'utf8')).toContain('one\n')
    expect(readFileSync(path.join(repo, 'app.txt'), 'utf8')).toContain('five\n')
    expect(git(repo, 'show', ':app.txt')).toBe(
      [
        'one',
        'two',
        'three',
        'four',
        'five',
        'six',
        'seven',
        'eight',
        'nine',
        'STAGED-ONLY-TEN',
        '',
      ].join('\n'),
    )

    // Put back restores both disk and exact prior index blob.
    await restoreRejectedFiles(repo, 't1', rejected!, store)
    expect(git(repo, 'show', ':app.txt')).toContain('STAGED-ONE\n')
    expect(git(repo, 'show', ':app.txt')).toContain('STAGED-ONLY-TEN\n')
    expect(git(repo, 'show', ':app.txt')).not.toContain('UNSTAGED-FIVE')
  })

  it('supports out-of-order Put back of two rejected staged hunks in the same file', async () => {
    writeFileSync(
      path.join(repo, 'app.txt'),
      [
        'STAGED-ONE',
        'two',
        'three',
        'four',
        'five',
        'six',
        'seven',
        'eight',
        'nine',
        'STAGED-TEN',
        '',
      ].join('\n'),
    )
    git(repo, 'add', 'app.txt')

    let diff = await readSessionDiff(repo, 't1', store)
    const file1 = diff.files.find((f) => f.path === 'app.txt')!
    let rejectedFirst: RejectedFiles | undefined
    diff = await reviewDiffHunk(
      repo,
      't1',
      diff.version,
      'app.txt',
      file1.hunks[0]!.id,
      'reject',
      store,
      (saved) => (rejectedFirst = saved),
    )
    const file2 = diff.files.find((f) => f.path === 'app.txt')!
    let rejectedSecond: RejectedFiles | undefined
    await reviewDiffHunk(
      repo,
      't1',
      diff.version,
      'app.txt',
      file2.hunks[0]!.id,
      'reject',
      store,
      (saved) => (rejectedSecond = saved),
    )

    expect(git(repo, 'diff', '--cached')).toBe('')

    // Put back the FIRST hunk out of order (after the second hunk was also rejected).
    await restoreRejectedFiles(repo, 't1', rejectedFirst!, store)
    expect(git(repo, 'diff', '--cached')).toContain('+STAGED-ONE')
    expect(git(repo, 'diff', '--cached')).not.toContain('STAGED-TEN')

    // Put back the SECOND hunk too.
    await restoreRejectedFiles(repo, 't1', rejectedSecond!, store)
    expect(git(repo, 'diff', '--cached')).toContain('+STAGED-ONE')
    expect(git(repo, 'diff', '--cached')).toContain('+STAGED-TEN')
  })

  it('preserves staged-only modification when rejecting a working-tree deletion (MD state)', async () => {
    writeFileSync(path.join(repo, 'old.txt'), 'STAGED_ONLY_MOD\nline 2\nline 3\n')
    git(repo, 'add', 'old.txt')
    rmSync(path.join(repo, 'old.txt'))

    const before = await readSessionDiff(repo, 't1', store)
    await reviewDiffFile(repo, 't1', before.version, 'old.txt', 'reject', store)

    expect(readFileSync(path.join(repo, 'old.txt'), 'utf8')).toBe('old content\nline 2\nline 3\n')
    expect(git(repo, 'show', ':old.txt')).toBe('STAGED_ONLY_MOD\nline 2\nline 3\n')
  })

  it('reverses only the rejected staged hunk without staging unrelated unstaged hunks in the same file', async () => {
    // Stage hunk 1 (top of file).
    writeFileSync(
      path.join(repo, 'app.txt'),
      [
        'STAGED-ONE',
        'two',
        'three',
        'four',
        'five',
        'six',
        'seven',
        'eight',
        'nine',
        'ten',
        '',
      ].join('\n'),
    )
    git(repo, 'add', 'app.txt')
    // Make an unstaged edit at hunk 2 (bottom of file).
    writeFileSync(
      path.join(repo, 'app.txt'),
      [
        'STAGED-ONE',
        'two',
        'three',
        'four',
        'five',
        'six',
        'seven',
        'eight',
        'nine',
        'UNSTAGED-TEN',
        '',
      ].join('\n'),
    )

    const before = await readSessionDiff(repo, 't1', store)
    const file = before.files.find((f) => f.path === 'app.txt')!
    expect(file.hunks).toHaveLength(2)

    let rejected: RejectedFiles | undefined
    await reviewDiffHunk(
      repo,
      't1',
      before.version,
      'app.txt',
      file.hunks[0]!.id,
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    // Hunk 1 is gone from disk AND from the index; hunk 2 stays unstaged (NOT staged!).
    expect(readFileSync(path.join(repo, 'app.txt'), 'utf8')).toContain('one\n')
    expect(readFileSync(path.join(repo, 'app.txt'), 'utf8')).toContain('UNSTAGED-TEN\n')
    expect(git(repo, 'diff', '--cached')).toBe('')
    expect(git(repo, 'status', '--porcelain').trim()).toBe('M app.txt')

    // Put back restores hunk 1 to BOTH disk and index, keeping hunk 2 unstaged.
    await restoreRejectedFiles(repo, 't1', rejected!, store)
    expect(git(repo, 'diff', '--cached')).toContain('+STAGED-ONE')
    expect(git(repo, 'diff', '--cached')).not.toContain('UNSTAGED-TEN')
    expect(readFileSync(path.join(repo, 'app.txt'), 'utf8')).toContain('UNSTAGED-TEN\n')
  })

  it('reverses a staged rename in both working tree and index', async () => {
    git(repo, 'mv', 'old.txt', 'moved.txt')
    writeFileSync(path.join(repo, 'moved.txt'), 'old content\nline 2\nline 3\nadded\n')
    git(repo, 'add', '--all')

    const before = await readSessionDiff(repo, 't1', store)
    let rejected: RejectedFiles | undefined
    await reviewDiffFile(
      repo,
      't1',
      before.version,
      'moved.txt',
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    expect(existsSync(path.join(repo, 'moved.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'old.txt'), 'utf8')).toBe('old content\nline 2\nline 3\n')
    expect(git(repo, 'status', '--porcelain')).toBe('')

    await restoreRejectedFiles(repo, 't1', rejected!, store)
    expect(existsSync(path.join(repo, 'old.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'moved.txt'), 'utf8')).toContain('added\n')
    expect(git(repo, 'status', '--porcelain').trim()).toBe('R  old.txt -> moved.txt')
  })

  it('reverses a staged deletion and restores it in both disk and index on Put back', async () => {
    git(repo, 'rm', '-q', 'old.txt')
    const before = await readSessionDiff(repo, 't1', store)
    let rejected: RejectedFiles | undefined
    await reviewDiffFile(
      repo,
      't1',
      before.version,
      'old.txt',
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    expect(readFileSync(path.join(repo, 'old.txt'), 'utf8')).toBe('old content\nline 2\nline 3\n')
    expect(git(repo, 'status', '--porcelain')).toBe('')

    await restoreRejectedFiles(repo, 't1', rejected!, store)
    expect(existsSync(path.join(repo, 'old.txt'))).toBe(false)
    expect(git(repo, 'status', '--porcelain').trim()).toBe('D  old.txt')
  })

  it('handles staged file rejection and Put back on an unborn repository (no HEAD yet)', async () => {
    const unborn = path.join(root, 'unborn')
    mkdirSync(unborn)
    git(unborn, 'init', '-q')
    writeFileSync(path.join(unborn, 'first.txt'), 'hello\n')
    git(unborn, 'add', 'first.txt')
    store.addThread({ id: 't-unborn', projectPath: unborn, provider: 'codex', title: 'unborn' })

    const before = await readSessionDiff(unborn, 't-unborn', store)
    let rejected: RejectedFiles | undefined
    await reviewDiffFile(
      unborn,
      't-unborn',
      before.version,
      'first.txt',
      'reject',
      store,
      (saved) => (rejected = saved),
    )

    expect(existsSync(path.join(unborn, 'first.txt'))).toBe(false)
    expect(git(unborn, 'ls-files')).toBe('')

    await restoreRejectedFiles(unborn, 't-unborn', rejected!, store)
    expect(readFileSync(path.join(unborn, 'first.txt'), 'utf8')).toBe('hello\n')
    expect(git(unborn, 'ls-files').trim()).toBe('first.txt')
  })

  it('reads session diff accurately inside a macOS NFD accented subfolder (S042)', async () => {
    const nfdDir = path.join(repo, 'uni', 'U\u0308bung')
    mkdirSync(nfdDir, { recursive: true })
    writeFileSync(path.join(nfdDir, 'note.txt'), 'initial\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'accented')

    writeFileSync(path.join(nfdDir, 'note.txt'), 'edited\n')
    store.addThread({ id: 't-nfd', projectPath: nfdDir, provider: 'codex', title: 'nfd' })
    const diff = await readSessionDiff(nfdDir, 't-nfd', store)
    expect(diff.files).toHaveLength(1)
    expect(diff.files[0]!.path.normalize('NFC')).toBe('uni/Übung/note.txt')
  })
})

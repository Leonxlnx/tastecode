import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  changedSince,
  changedSinceFor,
  clearSnapshotRefs,
  patchSince,
  resetSnapshotBackoff,
  restoreSnapshot,
  SnapshotTimedOutError,
  takeSnapshot,
} from './checkpoint.js'
import { reverseUnifiedDiff } from './diff-review.js'
import {
  checkoutFiles,
  commandWrittenPaths,
  ownOnly,
  partitionChangedFiles,
  writtenPaths,
  type WriteEvent,
} from './restore-scope.js'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })

function makeRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-restore-bugs-'))
  git(dir, 'init', '-q')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'user.name', 'Test User')
  writeFileSync(path.join(dir, 'file.txt'), 'line 1\nline 2\nline 3\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

const cmdEvent = (
  id: string,
  turnId: string,
  command: string,
  status: 'started' | 'completed' | 'failed' = 'completed',
): WriteEvent => ({
  type: status === 'started' ? 'item.started' : 'item.completed',
  item: {
    id,
    turnId,
    type: 'command',
    status,
    command,
    createdAt: 0,
  },
})

describe('S001: rename preservation on Undo and Restore', () => {
  let repo: string

  beforeEach(() => {
    repo = makeRepo()
  })

  afterEach(async () => {
    await clearSnapshotRefs(repo).catch(() => undefined)
    rmSync(repo, { recursive: true, force: true })
  })

  it('restores original file (with uncommitted edits) when agent moves and edits under a new name', async () => {
    writeFileSync(path.join(repo, 'file.txt'), 'line 1\nline 2\nline 3\nuncommitted line\n')
    const before = await takeSnapshot(repo)

    // Agent ran `mv file.txt renamed.txt` via shell and edited `renamed.txt` with edit tool.
    renameSync(path.join(repo, 'file.txt'), path.join(repo, 'renamed.txt'))
    writeFileSync(
      path.join(repo, 'renamed.txt'),
      'line 1\nline 2\nline 3\nuncommitted line\nagent added\n',
    )

    // Dialog preview (changedSinceFor) names both paths when only renamed.txt was reported.
    const listed = await changedSinceFor(repo, before.commit, ['renamed.txt'])
    expect(listed.sort()).toEqual(['file.txt', 'renamed.txt'])

    // Turn diff Undo (patchSince -> reverseUnifiedDiff) restores file.txt and deletes renamed.txt.
    const patch = await patchSince(repo, before.commit, ['renamed.txt'])
    expect(patch).toBeTruthy()
    expect(patch).toContain('file.txt')
    expect(patch).toContain('renamed.txt')

    await reverseUnifiedDiff(repo, patch!, before.commit)
    expect(existsSync(path.join(repo, 'renamed.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe(
      'line 1\nline 2\nline 3\nuncommitted line\n',
    )

    // Re-apply move and verify restoreSnapshot(..., ['renamed.txt']) also restores file.txt and is undoable.
    renameSync(path.join(repo, 'file.txt'), path.join(repo, 'renamed.txt'))
    writeFileSync(
      path.join(repo, 'renamed.txt'),
      'line 1\nline 2\nline 3\nuncommitted line\nagent added\n',
    )
    const replaced = await restoreSnapshot(repo, before.commit, undefined, ['renamed.txt'])
    expect(existsSync(path.join(repo, 'renamed.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe(
      'line 1\nline 2\nline 3\nuncommitted line\n',
    )
    expect(replaced.files?.sort()).toEqual(['file.txt', 'renamed.txt'])

    // Undo the restore -> moves back cleanly to renamed.txt.
    await restoreSnapshot(repo, replaced.commit, undefined, replaced.files)
    expect(existsSync(path.join(repo, 'file.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'renamed.txt'), 'utf8')).toBe(
      'line 1\nline 2\nline 3\nuncommitted line\nagent added\n',
    )
  })

  it('restores short rewritten moved files when the shell mv command is recorded', async () => {
    writeFileSync(path.join(repo, 'small.txt'), 'alpha\n')
    const before = await takeSnapshot(repo)

    renameSync(path.join(repo, 'small.txt'), path.join(repo, 'small-renamed.txt'))
    writeFileSync(path.join(repo, 'small-renamed.txt'), 'alpha\nbeta line added\n')

    const own = checkoutFiles(
      repo,
      writtenPaths([
        cmdEvent('c1', 't1', 'mv small.txt small-renamed.txt'),
        {
          type: 'item.completed',
          item: {
            id: 'f1',
            turnId: 't1',
            type: 'file_change',
            status: 'completed',
            path: 'small-renamed.txt',
            createdAt: 0,
          },
        },
      ]),
    )
    const replaced = await restoreSnapshot(repo, before.commit, undefined, own)
    expect(existsSync(path.join(repo, 'small-renamed.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'small.txt'), 'utf8')).toBe('alpha\n')
    expect(replaced.files?.sort()).toEqual(['small-renamed.txt', 'small.txt'])
  })

  it('pairs a heavily rewritten file inside a moved folder without restoring unrelated deletions', async () => {
    mkdirSync(path.join(repo, 'dir'))
    writeFileSync(path.join(repo, 'dir', 'keep.txt'), 'same content here\nline two\n')
    writeFileSync(path.join(repo, 'dir', 'rewritten.txt'), 'old short\n')
    writeFileSync(path.join(repo, 'unrelated.txt'), 'user file\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'add dir and unrelated')
    const before = await takeSnapshot(repo)

    // User deletes unrelated.txt outside this chat.
    rmSync(path.join(repo, 'unrelated.txt'))
    // Agent moves dir/ -> moved/ and completely rewrites moved/rewritten.txt.
    renameSync(path.join(repo, 'dir'), path.join(repo, 'moved'))
    writeFileSync(
      path.join(repo, 'moved', 'rewritten.txt'),
      'completely different content that defeats similarity matching\n',
    )

    await restoreSnapshot(repo, before.commit, undefined, ['moved/rewritten.txt'])
    expect(existsSync(path.join(repo, 'moved', 'rewritten.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'dir', 'rewritten.txt'), 'utf8')).toBe('old short\n')
    // Unrelated user deletion must stay deleted.
    expect(existsSync(path.join(repo, 'unrelated.txt'))).toBe(false)
  })
})

describe('S041: shell command write tracking and restore-scope', () => {
  let repo: string

  beforeEach(() => {
    repo = makeRepo()
  })

  afterEach(async () => {
    await clearSnapshotRefs(repo).catch(() => undefined)
    rmSync(repo, { recursive: true, force: true })
  })

  it('extracts write/move/delete targets from shell commands while ignoring read-only inputs', () => {
    expect(
      commandWrittenPaths(`/bin/zsh -lc 'printf "two" > cl2.txt && mv a.txt cl-moved.txt'`).sort(),
    ).toEqual(['a.txt', 'cl-moved.txt', 'cl2.txt'])

    expect(commandWrittenPaths('git mv old.ts new.ts && rm obsolete.txt')).toEqual([
      'old.ts',
      'new.ts',
      'obsolete.txt',
    ])

    // cp only writes destination, never source; read-only commands yield nothing.
    expect(commandWrittenPaths('cp source.txt dest.txt')).toEqual(['dest.txt'])
    expect(commandWrittenPaths('cat user.txt | grep foo > /dev/null 2>&1')).toEqual([])
    expect(commandWrittenPaths('git status && git diff user.txt')).toEqual([])

    // cd prefix + sed -i + tee
    expect(
      commandWrittenPaths(`cd pkg && sed -i '' 's/a/b/' mod.ts && echo x | tee log.txt`).sort(),
    ).toEqual(['pkg/log.txt', 'pkg/mod.ts'])
  })

  it('includes completed command targets in writtenPaths and skips failed commands', () => {
    expect(
      writtenPaths([
        cmdEvent('c1', 't1', 'printf "two" > cl2.txt && mv a.txt cl-moved.txt', 'completed'),
        cmdEvent('c2', 't1', 'rm denied.txt', 'failed'),
      ]).sort(),
    ).toEqual(['a.txt', 'cl-moved.txt', 'cl2.txt'])
  })

  it('restores shell-written and shell-moved files while leaving concurrent user edits untouched', async () => {
    writeFileSync(path.join(repo, 'a.txt'), 'original a\n')
    writeFileSync(path.join(repo, 'user.txt'), 'user original\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'seed')
    const before = await takeSnapshot(repo)

    // Agent writes via shell only (no file_change events).
    writeFileSync(path.join(repo, 'cl2.txt'), 'two\n')
    renameSync(path.join(repo, 'a.txt'), path.join(repo, 'cl-moved.txt'))
    // User edits user.txt concurrently.
    writeFileSync(path.join(repo, 'user.txt'), 'user edited\n')

    const own = checkoutFiles(
      repo,
      writtenPaths([
        cmdEvent('c1', 't1', 'printf "two" > cl2.txt && mv a.txt cl-moved.txt', 'completed'),
      ]),
    )
    const allChanged = await changedSince(repo, before.commit)
    const partitioned = partitionChangedFiles(allChanged, own)
    expect(partitioned.own.sort()).toEqual(['a.txt', 'cl-moved.txt', 'cl2.txt'])
    expect(partitioned.other).toEqual(['user.txt'])

    await restoreSnapshot(repo, before.commit, undefined, own)
    expect(existsSync(path.join(repo, 'cl2.txt'))).toBe(false)
    expect(existsSync(path.join(repo, 'cl-moved.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('original a\n')
    expect(readFileSync(path.join(repo, 'user.txt'), 'utf8')).toBe('user edited\n')
  })

  it('verifies whole-folder move via snapshots in changedSinceFor and restoreSnapshot without blind recursive matching in ownOnly', async () => {
    mkdirSync(path.join(repo, 'old-dir'))
    writeFileSync(path.join(repo, 'old-dir', 'nested.txt'), 'hello\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'dir')
    const before = await takeSnapshot(repo)

    renameSync(path.join(repo, 'old-dir'), path.join(repo, 'new-dir'))
    const own = checkoutFiles(repo, writtenPaths([cmdEvent('c1', 't1', 'mv old-dir new-dir')]))
    // ownOnly uses exact file matching only (never recursive directory prefixes).
    expect(ownOnly(['old-dir/nested.txt', 'new-dir/nested.txt', 'other.txt'], own)).toEqual([])
    // Snapshot-backed changedSinceFor & restoreSnapshot verify the whole-folder move safely.
    expect((await changedSinceFor(repo, before.commit, own)).sort()).toEqual([
      'new-dir/nested.txt',
      'old-dir/nested.txt',
    ])

    await restoreSnapshot(repo, before.commit, undefined, own)
    expect(existsSync(path.join(repo, 'new-dir', 'nested.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'old-dir', 'nested.txt'), 'utf8')).toBe('hello\n')
  })
})

describe('S042: accented / NFD subfolder paths on macOS', () => {
  let repo: string

  beforeEach(() => {
    repo = makeRepo()
  })

  afterEach(async () => {
    await clearSnapshotRefs(repo).catch(() => undefined)
    rmSync(repo, { recursive: true, force: true })
  })

  it('snapshots and restores changes inside an NFD accented subfolder with core.precomposeunicode=true', async () => {
    const nfdSub = path.join('uni', 'U\u0308bung')
    const nfcSub = path.join('uni', '\u00dcbung')
    const nfdDir = path.join(repo, nfdSub)
    const nfcDir = path.join(repo, nfcSub)
    mkdirSync(nfdDir, { recursive: true })
    writeFileSync(path.join(nfdDir, 'a.txt'), 'before\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'accented folder')

    const before = await takeSnapshot(nfdDir)
    expect(before.clean).toBe(true)

    writeFileSync(path.join(nfdDir, 'a.txt'), 'after\n')
    writeFileSync(path.join(nfdDir, 'b.txt'), 'added\n')

    const after = await takeSnapshot(nfdDir)
    expect(after.clean).toBe(false)
    expect(after.commit).not.toBe(before.commit)

    const changed = await changedSince(nfdDir, before.commit)
    expect(changed.length).toBe(2)

    // Mixed NFC/NFD absolute paths from agent still match in checkoutFiles & restoreSnapshot.
    const own = checkoutFiles(nfdDir, [path.join(nfcDir, 'a.txt'), path.join(nfdDir, 'b.txt')])
    expect(own.length).toBeGreaterThanOrEqual(2)

    await restoreSnapshot(nfdDir, before.commit, undefined, own)
    expect(readFileSync(path.join(nfdDir, 'a.txt'), 'utf8')).toBe('before\n')
    expect(existsSync(path.join(nfdDir, 'b.txt'))).toBe(false)
  })

  it('also works when core.precomposeunicode is explicitly false', async () => {
    git(repo, 'config', 'core.precomposeunicode', 'false')
    const nfdDir = path.join(repo, 'uni', 'U\u0308bung')
    mkdirSync(nfdDir, { recursive: true })
    writeFileSync(path.join(nfdDir, 'a.txt'), 'before\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'accented raw')

    const before = await takeSnapshot(nfdDir)
    writeFileSync(path.join(nfdDir, 'a.txt'), 'after\n')
    const after = await takeSnapshot(nfdDir)
    expect(after.clean).toBe(false)
    expect(after.commit).not.toBe(before.commit)
  })
})

describe('S048: large untracked files and timeout backoff', () => {
  let repo: string

  beforeEach(() => {
    resetSnapshotBackoff()
    repo = makeRepo()
  })

  afterEach(async () => {
    resetSnapshotBackoff()
    await clearSnapshotRefs(repo).catch(() => undefined)
    rmSync(repo, { recursive: true, force: true })
  })

  it('skips oversized untracked files, reports them, and preserves them on full-folder recovery restore', async () => {
    const before = await takeSnapshot(repo, { maxUntrackedBytes: 1024 })
    writeFileSync(path.join(repo, 'file.txt'), 'modified\n')
    writeFileSync(path.join(repo, 'small.txt'), 'small\n')
    const huge = Buffer.alloc(4096, 0x41)
    writeFileSync(path.join(repo, 'huge.bin'), huge)

    const snap = await takeSnapshot(repo, { maxUntrackedBytes: 1024 })
    expect(snap.clean).toBe(false)
    expect(snap.skippedUntracked).toEqual(['huge.bin'])

    const treeFiles = git(repo, 'ls-tree', '-r', '--name-only', snap.commit).trim().split('\n')
    expect(treeFiles).toContain('file.txt')
    expect(treeFiles).toContain('small.txt')
    expect(treeFiles).not.toContain('huge.bin')
    expect(before.clean).toBe(true)

    // Full-folder recovery restore (only === undefined) must restore file.txt, remove small.txt,
    // and NOT delete the skipped huge.bin.
    await restoreSnapshot(repo, before.commit, undefined, undefined, { maxUntrackedBytes: 1024 })
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('line 1\nline 2\nline 3\n')
    expect(existsSync(path.join(repo, 'small.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'huge.bin')).equals(huge)).toBe(true)
  })

  it('refuses restore instead of overwriting an unbacked-up oversized untracked file colliding with checkpoint', async () => {
    writeFileSync(path.join(repo, 'asset.bin'), 'small original\n')
    git(repo, 'add', 'asset.bin')
    git(repo, 'commit', '-q', '-m', 'add asset')
    const before = await takeSnapshot(repo, { maxUntrackedBytes: 1024 })

    // Remove tracked asset and replace with an oversized untracked file at the same path.
    git(repo, 'rm', '-q', 'asset.bin')
    git(repo, 'commit', '-q', '-m', 'remove asset')
    const huge = Buffer.alloc(4096, 0x42)
    writeFileSync(path.join(repo, 'asset.bin'), huge)

    await expect(
      restoreSnapshot(repo, before.commit, undefined, undefined, { maxUntrackedBytes: 1024 }),
    ).rejects.toThrow('large untracked file skipped by snapshots')
    expect(readFileSync(path.join(repo, 'asset.bin')).equals(huge)).toBe(true)
  })

  it('backs off after a snapshot timeout until working tree changes, and cleans new tmp_pack files only', async () => {
    const packDir = path.join(repo, '.git', 'objects', 'pack')
    mkdirSync(packDir, { recursive: true })
    // Pre-existing tmp_pack from another concurrent git process must NOT be touched.
    const preExisting = path.join(packDir, 'tmp_pack_preexisting')
    writeFileSync(preExisting, 'other git process')

    writeFileSync(path.join(repo, 'file.txt'), 'changed for timeout\n')
    // Force an immediate timeout (1 ms is shorter than git startup + add).
    await expect(takeSnapshot(repo, { timeoutMs: 1 })).rejects.toThrow(SnapshotTimedOutError)
    expect(existsSync(preExisting)).toBe(true)

    // Immediate retry with unchanged HEAD/status fails fast from backoff.
    const start = Date.now()
    await expect(takeSnapshot(repo, { timeoutMs: 60_000 })).rejects.toThrow(SnapshotTimedOutError)
    expect(Date.now() - start).toBeLessThan(5_000)

    // Once working tree status changes (new file added), backoff resets and snapshot succeeds.
    writeFileSync(path.join(repo, 'another.txt'), 'condition changed\n')
    const recovered = await takeSnapshot(repo)
    expect(recovered.clean).toBe(false)
    expect(existsSync(preExisting)).toBe(true)
  })
})

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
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
  writtenPaths,
  type WriteEvent,
} from './restore-scope.js'

const tempDirs: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

function makeRepo(prefix = 'restore-safety-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.name', 'Test'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  return dir
}

function cmdEvent(
  id: string,
  turnId: string,
  command: string,
  status: 'started' | 'completed' | 'failed' = 'completed',
  exitCode?: number,
): WriteEvent {
  return {
    type: status === 'started' ? 'item.started' : 'item.completed',
    item: {
      id,
      turnId,
      type: 'command',
      status,
      command,
      ...(exitCode !== undefined ? { exitCode } : {}),
      createdAt: 0,
    },
  }
}

afterEach(async () => {
  resetSnapshotBackoff()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await clearSnapshotRefs(dir).catch(() => undefined)
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Finding 1: no directory guessing or recursive prefix deletion', () => {
  it('mv single file into existing dir without trailing slash preserves unrelated user edits and new nested files', async () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, 'src/nested'), { recursive: true })
    writeFileSync(path.join(repo, 'tmp.txt'), 'temp\n')
    writeFileSync(path.join(repo, 'src/user-edit.ts'), 'original\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'src/user-edit.ts'), 'USER UNCOMMITTED WORK\n')
    writeFileSync(path.join(repo, 'src/nested/user-notes.ts'), 'USER BRAND NEW FILE\n')

    renameSync(path.join(repo, 'tmp.txt'), path.join(repo, 'src/tmp.txt'))

    const own = checkoutFiles(repo, writtenPaths([cmdEvent('c1', 't1', 'mv tmp.txt src')]))
    expect(ownOnly(['src/user-edit.ts', 'src/nested/user-notes.ts'], own)).toEqual([])

    const listed = await changedSinceFor(repo, c0.commit, own)
    expect(listed.sort()).toEqual(['src/tmp.txt', 'tmp.txt'])

    // patchSince must also never widen `src` to unrelated files under src/.
    const patch = await patchSince(repo, c0.commit, own)
    expect(patch).toBeTruthy()
    expect(patch).not.toContain('user-edit.ts')
    expect(patch).not.toContain('user-notes.ts')

    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(readFileSync(path.join(repo, 'tmp.txt'), 'utf8')).toBe('temp\n')
    expect(existsSync(path.join(repo, 'src/tmp.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'src/user-edit.ts'), 'utf8')).toBe(
      'USER UNCOMMITTED WORK\n',
    )
    expect(readFileSync(path.join(repo, 'src/nested/user-notes.ts'), 'utf8')).toBe(
      'USER BRAND NEW FILE\n',
    )
  })

  it('cp/mv/install/ln with trailing slash or multiple sources never emits bare directory target', async () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, 'src/sub'), { recursive: true })
    writeFileSync(path.join(repo, 'tmp.txt'), 'temp\n')
    writeFileSync(path.join(repo, 'src/sub/keep.ts'), 'v1\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'src/sub/keep.ts'), 'USER EDIT\n')
    writeFileSync(path.join(repo, 'src/sub/new-user.ts'), 'USER NEW\n')
    writeFileSync(path.join(repo, 'src/tmp.txt'), 'temp\n')

    expect(commandWrittenPaths('cp tmp.txt src/')).toEqual(['src/tmp.txt'])
    expect(commandWrittenPaths('cp a.txt b.txt src')).toEqual(['src/a.txt', 'src/b.txt'])
    expect(commandWrittenPaths('mv tmp.txt src/')).toEqual(['tmp.txt', 'src/tmp.txt'])
    expect(commandWrittenPaths('install a.txt src/')).toEqual(['src/a.txt'])
    expect(commandWrittenPaths('ln -s target src/')).toEqual(['src/target'])
    expect(commandWrittenPaths('chmod 755 src')).toEqual([])
    expect(commandWrittenPaths('touch src')).toEqual([])
    expect(commandWrittenPaths('rm -rf src')).toEqual([])

    const own = checkoutFiles(repo, writtenPaths([cmdEvent('c1', 't1', 'cp tmp.txt src/')]))
    expect(own).toEqual(['src/tmp.txt'])

    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(existsSync(path.join(repo, 'src/tmp.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'src/sub/keep.ts'), 'utf8')).toBe('USER EDIT\n')
    expect(readFileSync(path.join(repo, 'src/sub/new-user.ts'), 'utf8')).toBe('USER NEW\n')
  })
})

describe('Finding 2: conditional, dry-run, no-clobber, and failed commands never claim ownership', () => {
  it('refuses short-circuited || guard (`[ -f config.local.ts ] || cp ...`) and preserves user edit', async () => {
    const repo = makeRepo()
    writeFileSync(path.join(repo, 'config.example.ts'), 'example\n')
    writeFileSync(path.join(repo, 'config.local.ts'), 'v1\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'config.local.ts'), 'USER LOCAL CONFIG\n')

    const command = '[ -f config.local.ts ] || cp config.example.ts config.local.ts'
    const own = checkoutFiles(repo, writtenPaths([cmdEvent('c1', 't1', command, 'completed', 0)]))
    expect(own).toEqual([])

    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(readFileSync(path.join(repo, 'config.local.ts'), 'utf8')).toBe('USER LOCAL CONFIG\n')
  })

  it('refuses multiline if/then/fi, false && ... || true, and semicolon-masked && statements', async () => {
    const repo = makeRepo()
    writeFileSync(path.join(repo, 'user-work.ts'), 'v1\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'user-work.ts'), 'USER WORK\n')

    const ifCmd = 'if [ -f does-not-exist ]; then\n  rm user-work.ts\nfi'
    expect(commandWrittenPaths(ifCmd)).toEqual([])
    expect(commandWrittenPaths('false && rm user-work.ts || true')).toEqual([])
    expect(commandWrittenPaths('grep -q nope file.txt && rm user-work.ts; echo ok')).toEqual([])

    const own = checkoutFiles(repo, writtenPaths([cmdEvent('c1', 't1', ifCmd, 'completed', 0)]))
    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(readFileSync(path.join(repo, 'user-work.ts'), 'utf8')).toBe('USER WORK\n')
  })

  it('never overwrites or snapshots a newly gitignored secret file via conditional command', async () => {
    const repo = makeRepo()
    writeFileSync(path.join(repo, '.env.example'), 'API_KEY=placeholder\n')
    writeFileSync(path.join(repo, '.env.local'), 'API_KEY=old-dummy\n')
    git(repo, ['add', '.env.example'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, '.gitignore'), '.env.local\n')
    writeFileSync(path.join(repo, '.env.local'), 'API_KEY=REAL_USER_SECRET\n')

    const command = '[ -f .env.local ] || cp .env.example .env.local'
    const own = checkoutFiles(repo, writtenPaths([cmdEvent('c1', 't1', command, 'completed', 0)]))
    expect(own).toEqual([])

    const replaced = await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(readFileSync(path.join(repo, '.env.local'), 'utf8')).toBe('API_KEY=REAL_USER_SECRET\n')
    const tree = git(repo, ['ls-tree', '-r', '--name-only', replaced.commit])
    expect(tree).not.toContain('.env.local')
  })

  it('skips dry-run, no-clobber, interactive, recursive, and non-zero/started commands', () => {
    expect(commandWrittenPaths('git rm -n user.ts')).toEqual([])
    expect(commandWrittenPaths('git rm --dry-run user.ts')).toEqual([])
    expect(commandWrittenPaths('git rm --cached user.ts')).toEqual([])
    expect(commandWrittenPaths('git rm -r src')).toEqual([])
    expect(commandWrittenPaths('git mv -n user.ts other.ts')).toEqual([])
    expect(commandWrittenPaths('cp -n template.ts user.ts')).toEqual([])
    expect(commandWrittenPaths('cp -r a b')).toEqual([])
    expect(commandWrittenPaths('mv -n tmp.ts user.ts')).toEqual([])

    expect(
      writtenPaths([
        cmdEvent('c-exit1', 't1', 'rm user.ts', 'completed', 1),
        cmdEvent('c-guard', 't1', 'test -f does-not-exist && rm user.ts', 'completed', 1),
        cmdEvent('c-started', 't1', 'rm pending.ts', 'started'),
      ]),
    ).toEqual([])

    // Legitimate command with `.` as argument (not command position) still works.
    expect(commandWrittenPaths('git add . && rm obsolete.txt')).toEqual(['obsolete.txt'])
  })
})

describe('Finding 3: heredocs, unresolved cd/pushd/git -C, and bash [[ ... ]]', () => {
  it('ignores heredoc bodies while still capturing outer redirect target', async () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, 'src'), { recursive: true })
    mkdirSync(path.join(repo, 'app'), { recursive: true })
    writeFileSync(path.join(repo, 'src/main.ts'), 'v1\n')
    writeFileSync(path.join(repo, 'app/index.ts'), 'v1\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'src/main.ts'), 'USER SRC EDIT\n')
    writeFileSync(path.join(repo, 'app/index.ts'), 'USER APP EDIT\n')

    const command = ["cat <<'EOF' > notes.md", '> src', 'rm -rf app', 'EOF'].join('\n')
    writeFileSync(path.join(repo, 'notes.md'), '> src\nrm -rf app\n')

    const own = checkoutFiles(repo, writtenPaths([cmdEvent('c1', 't1', command)]))
    expect(own).toEqual(['notes.md'])

    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(existsSync(path.join(repo, 'notes.md'))).toBe(false)
    expect(readFileSync(path.join(repo, 'src/main.ts'), 'utf8')).toBe('USER SRC EDIT\n')
    expect(readFileSync(path.join(repo, 'app/index.ts'), 'utf8')).toBe('USER APP EDIT\n')
  })

  it('refuses relative paths after variable cd, pushd/popd, unresolved git -C, env -C, and bash [[ ]]', async () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, 'src'), { recursive: true })
    writeFileSync(path.join(repo, 'src/real.ts'), 'v1\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'src/real.ts'), 'USER REAL WORK\n')
    writeFileSync(path.join(repo, 'src/new.ts'), 'USER NEW WORK\n')

    expect(commandWrittenPaths('cd "$TMPDIR" && rm -rf src')).toEqual([])
    expect(commandWrittenPaths('cd "$TMPDIR" && rm src/real.ts')).toEqual([])
    expect(commandWrittenPaths('cd $(mktemp -d) && rm src/real.ts')).toEqual([])
    expect(commandWrittenPaths('pushd /tmp && rm src/real.ts && popd')).toEqual([])
    expect(commandWrittenPaths('git -C "$TMPDIR" rm src/real.ts')).toEqual([])
    expect(commandWrittenPaths('env -C /tmp rm src/real.ts')).toEqual([])
    expect(commandWrittenPaths('[[ "$x" > src ]]')).toEqual([])

    const own = checkoutFiles(
      repo,
      writtenPaths([cmdEvent('c1', 't1', 'cd "$TMPDIR" && rm -rf src')]),
    )
    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(readFileSync(path.join(repo, 'src/real.ts'), 'utf8')).toBe('USER REAL WORK\n')
    expect(readFileSync(path.join(repo, 'src/new.ts'), 'utf8')).toBe('USER NEW WORK\n')
  })
})

describe('Finding 5: S001 rename guard and strict 50% / verified-folder-move rules', () => {
  it('refuses patchSince when an added file has an unpaired deleted file without verified rename match, and succeeds when shell mv provides exact ownership', async () => {
    const repo = makeRepo()
    writeFileSync(path.join(repo, 'file.txt'), 'hello\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    renameSync(path.join(repo, 'file.txt'), path.join(repo, 'renamed.txt'))
    writeFileSync(path.join(repo, 'renamed.txt'), 'hello world\nextra line\n')

    // Without the shell `mv` source, similarity is 0% (<50%): refuse with recovery snapshot commit
    // instead of emitting a destructive `new file` patch that would delete the only remaining copy.
    await expect(patchSince(repo, c0.commit, ['renamed.txt'])).rejects.toThrow(
      /Refusing to build an undo patch.*renamed\.txt.*file\.txt.*snapshot [a-f0-9]{40}/,
    )
    expect(readFileSync(path.join(repo, 'renamed.txt'), 'utf8')).toBe('hello world\nextra line\n')

    // With shell `mv file.txt renamed.txt` recorded, exact ownership covers both files and Undo works.
    const own = checkoutFiles(
      repo,
      writtenPaths([
        cmdEvent('c1', 't1', 'mv file.txt renamed.txt'),
        {
          type: 'item.completed',
          item: {
            id: 'f1',
            turnId: 't1',
            type: 'file_change',
            status: 'completed',
            path: 'renamed.txt',
            createdAt: 0,
          },
        },
      ]),
    )
    const patch = await patchSince(repo, c0.commit, own)
    expect(patch).toBeTruthy()
    expect(patch).toContain('file.txt')
    expect(patch).toContain('renamed.txt')
    await reverseUnifiedDiff(repo, patch!, c0.commit)
    expect(existsSync(path.join(repo, 'renamed.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('hello\n')
  })

  it('does not falsely resurrect a 30%-similar unrelated user-deleted file on Restore', async () => {
    const repo = makeRepo()
    const boilerplate =
      [
        'import { z } from "zod"',
        'import path from "node:path"',
        'import { readFile } from "node:fs/promises"',
        'export const VERSION = 1',
        'export function alpha() { return 1 }',
        'export function beta() { return 2 }',
      ].join('\n') + '\n'
    writeFileSync(path.join(repo, 'user-deleted.ts'), boilerplate)
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'user-deleted.ts'))
    writeFileSync(
      path.join(repo, 'agent-new.ts'),
      [
        'import { z } from "zod"',
        'import path from "node:path"',
        'import { readFile } from "node:fs/promises"',
        'export const OTHER = "completely different"',
        'export function gamma(x: number) { return x * 42 }',
        'export function delta(y: string) { return y.trim() }',
        'export function epsilon() { return true }',
      ].join('\n') + '\n',
    )

    await restoreSnapshot(repo, c0.commit, undefined, ['agent-new.ts'])
    expect(existsSync(path.join(repo, 'agent-new.ts'))).toBe(false)
    expect(existsSync(path.join(repo, 'user-deleted.ts'))).toBe(false)
  })

  it('does not treat moving a single file between two existing dirs as a whole-folder move', async () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, 'src/old'), { recursive: true })
    mkdirSync(path.join(repo, 'src/new'), { recursive: true })
    writeFileSync(path.join(repo, 'src/old/helper.ts'), 'export const helper = () => 123\n')
    writeFileSync(path.join(repo, 'src/old/index.ts'), 'OLD INDEX CONTENT\n')
    writeFileSync(path.join(repo, 'src/new/existing.ts'), 'already here\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    renameSync(path.join(repo, 'src/old/helper.ts'), path.join(repo, 'src/new/helper.ts'))
    rmSync(path.join(repo, 'src/old/index.ts'))
    writeFileSync(path.join(repo, 'src/new/index.ts'), 'completely unrelated brand new barrel\n')

    await restoreSnapshot(repo, c0.commit, undefined, ['src/new/helper.ts', 'src/new/index.ts'])
    expect(existsSync(path.join(repo, 'src/old/helper.ts'))).toBe(true)
    expect(existsSync(path.join(repo, 'src/new/helper.ts'))).toBe(false)
    expect(existsSync(path.join(repo, 'src/new/index.ts'))).toBe(false)
    // User's unrelated deletion in src/old must stay deleted.
    expect(existsSync(path.join(repo, 'src/old/index.ts'))).toBe(false)
  })
})

describe('Finding 6 & 7: S048 oversized dir collisions and isolated temporary Git objects', () => {
  it('refuses restore when an oversized untracked file sits inside a directory that replaced a checkpoint file', async () => {
    const repo = makeRepo()
    writeFileSync(path.join(repo, 'weights'), 'small file at C0\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'weights'))
    mkdirSync(path.join(repo, 'weights'))
    const bigPath = path.join(repo, 'weights/model.bin')
    writeFileSync(bigPath, 'BIG')
    truncateSync(bigPath, 101 * 1024 * 1024)

    await expect(restoreSnapshot(repo, c0.commit)).rejects.toThrow(
      'large untracked file skipped by snapshots',
    )
    expect(existsSync(bigPath)).toBe(true)

    // Scoped restore targeting `weights` must also refuse instead of wiping weights/model.bin.
    await expect(restoreSnapshot(repo, c0.commit, undefined, ['weights'])).rejects.toThrow(
      'large untracked file skipped by snapshots',
    )
    expect(existsSync(bigPath)).toBe(true)
  })

  it('refuses restore when an oversized untracked file stands where the checkpoint has a directory', async () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, 'weights'))
    writeFileSync(path.join(repo, 'weights/config.json'), '{}\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const c0 = await takeSnapshot(repo, { maxUntrackedBytes: 1024 })
    rmSync(path.join(repo, 'weights'), { recursive: true, force: true })
    const bigFile = path.join(repo, 'weights')
    writeFileSync(bigFile, Buffer.alloc(4096, 0x55))

    await expect(
      restoreSnapshot(repo, c0.commit, undefined, undefined, { maxUntrackedBytes: 1024 }),
    ).rejects.toThrow('large untracked file skipped by snapshots')
    expect(existsSync(bigFile)).toBe(true)
  })

  it('never deletes concurrent user Git tmp_obj_* or tmp_pack_* files on snapshot timeout', async () => {
    const repo = makeRepo()
    writeFileSync(path.join(repo, 'a.txt'), 'v1\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'init'])

    const objectsDir = path.join(repo, '.git', 'objects')
    const packDir = path.join(objectsDir, 'pack')
    const bucketDir = path.join(objectsDir, 'ab')
    mkdirSync(packDir, { recursive: true })
    mkdirSync(bucketDir, { recursive: true })

    // Simulate active temp files created concurrently by a user's `git commit` / `git fetch`.
    const concurrentPack = path.join(packDir, 'tmp_pack_concurrent_user')
    const concurrentObj = path.join(bucketDir, 'tmp_obj_concurrent_user')
    writeFileSync(concurrentPack, 'user pack in progress')
    writeFileSync(concurrentObj, 'user loose obj in progress')

    writeFileSync(path.join(repo, 'a.txt'), 'changed for timeout\n')
    await expect(takeSnapshot(repo, { timeoutMs: 1 })).rejects.toThrow(SnapshotTimedOutError)

    expect(readFileSync(concurrentPack, 'utf8')).toBe('user pack in progress')
    expect(readFileSync(concurrentObj, 'utf8')).toBe('user loose obj in progress')
  })
})

describe('S042 regression: sparse checkout with materialized file outside sparse cone', () => {
  it('allows clean snapshot when only files excluded by sparse-checkout rules differ from HEAD', async () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, 'in'))
    mkdirSync(path.join(repo, 'out'))
    writeFileSync(path.join(repo, 'in/one.txt'), 'original\n')
    writeFileSync(path.join(repo, 'out/one.txt'), 'original\n')
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-m', 'folders'])

    writeFileSync(path.join(repo, 'out/one.txt'), 'next\n')
    git(repo, ['commit', '-a', '-m', 'next'])
    const next = git(repo, ['rev-parse', 'HEAD']).trim()
    git(repo, ['reset', '--hard', 'HEAD~1'])
    git(repo, ['sparse-checkout', 'set', 'in'])

    const first = await takeSnapshot(repo)
    git(repo, ['merge', '--ff-only', next])
    writeFileSync(path.join(repo, 'in/one.txt'), 'agent edit\n')

    const replaced = await restoreSnapshot(repo, first.commit)
    expect(readFileSync(path.join(repo, 'in/one.txt'), 'utf8')).toBe('original\n')

    // Taking a snapshot after restore materialized out/one.txt must not falsely throw.
    const afterRestore = await takeSnapshot(repo)
    expect(afterRestore.clean).toBe(true)

    await restoreSnapshot(repo, replaced.commit)
    expect(readFileSync(path.join(repo, 'in/one.txt'), 'utf8')).toBe('agent edit\n')
  })
})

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
import { describe, expect, it, onTestFinished } from 'vitest'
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
  ChatShell,
  checkoutFiles,
  commandWrittenPaths,
  ownOnly,
  writtenPaths,
  type WriteEvent,
} from './restore-scope.js'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

function makeRepo(files: Record<string, string>, tracked = '-A'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'restore-safety-'))
  onTestFinished(async () => {
    resetSnapshotBackoff()
    await clearSnapshotRefs(dir).catch(() => undefined)
    rmSync(dir, { recursive: true, force: true })
  })
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.name', 'Test'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  // Git for Windows would write its own line ends otherwise.
  git(dir, ['config', 'core.autocrlf', 'false'])
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(dir, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, contents)
  }
  git(dir, ['add', tracked])
  git(dir, ['commit', '-m', 'init'])
  return dir
}

function cmdEvent(
  id: string,
  command: string,
  status: 'started' | 'completed' | 'failed' = 'completed',
  exitCode?: number,
): WriteEvent {
  return {
    type: status === 'started' ? 'item.started' : 'item.completed',
    item: {
      id,
      turnId: 't1',
      type: 'command',
      status,
      command,
      ...(exitCode !== undefined ? { exitCode } : {}),
      createdAt: 0,
    },
  }
}

function ownedBy(repo: string, command: string, exitCode?: number): string[] {
  return checkoutFiles(repo, writtenPaths([cmdEvent('c1', command, 'completed', exitCode)]))
}

describe('Finding 1: no directory guessing or recursive prefix deletion', () => {
  it.each([
    ['mv -t src dir/a dir/b', ['dir/a', 'dir/b', 'src/a', 'src/b']],
    ['cp --target-directory=src -- -n', ['src/-n']],
    ['install -m 755 -o user -g group -t bin app', ['bin/app']],
    ['ln -s -S .bak --target-directory src dir/file', ['src/file']],
    ['mv -t "$DIR" a b', []],
    ['cp -t src --no-clobber a', []],
    ['ln -i a b', []],
    ['install -d bin', []],
  ])('tracks only explicit file targets for %s', (command, files) => {
    expect(commandWrittenPaths(command)).toEqual(files)
  })

  it('mv single file into existing dir without trailing slash preserves unrelated user edits and new nested files', async () => {
    const repo = makeRepo({ 'tmp.txt': 'temp\n', 'src/user-edit.ts': 'original\n' })
    mkdirSync(path.join(repo, 'src/nested'), { recursive: true })
    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'src/user-edit.ts'), 'USER UNCOMMITTED WORK\n')
    writeFileSync(path.join(repo, 'src/nested/user-notes.ts'), 'USER BRAND NEW FILE\n')

    renameSync(path.join(repo, 'tmp.txt'), path.join(repo, 'src/tmp.txt'))

    const own = ownedBy(repo, 'mv tmp.txt src')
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
    const repo = makeRepo({ 'tmp.txt': 'temp\n', 'src/sub/keep.ts': 'v1\n' })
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
    expect(commandWrittenPaths('rm -ri src')).toEqual([])

    const own = ownedBy(repo, 'cp tmp.txt src/')
    expect(own).toEqual(['src/tmp.txt'])

    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(existsSync(path.join(repo, 'src/tmp.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'src/sub/keep.ts'), 'utf8')).toBe('USER EDIT\n')
    expect(readFileSync(path.join(repo, 'src/sub/new-user.ts'), 'utf8')).toBe('USER NEW\n')
  })
})

describe('Finding 2: conditional, dry-run, no-clobber, and failed commands never claim ownership', () => {
  it('refuses short-circuited || guard (`[ -f config.local.ts ] || cp ...`) and preserves user edit', async () => {
    const repo = makeRepo({ 'config.example.ts': 'example\n', 'config.local.ts': 'v1\n' })
    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'config.local.ts'), 'USER LOCAL CONFIG\n')

    const command = '[ -f config.local.ts ] || cp config.example.ts config.local.ts'
    const own = ownedBy(repo, command, 0)
    expect(own).toEqual([])

    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(readFileSync(path.join(repo, 'config.local.ts'), 'utf8')).toBe('USER LOCAL CONFIG\n')
  })

  it('refuses multiline if/then/fi, false && ... || true, and semicolon-masked && statements', async () => {
    const repo = makeRepo({ 'user-work.ts': 'v1\n' })
    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'user-work.ts'), 'USER WORK\n')

    const ifCmd = 'if [ -f does-not-exist ]; then\n  rm user-work.ts\nfi'
    expect(commandWrittenPaths(ifCmd)).toEqual([])
    expect(commandWrittenPaths('false && rm user-work.ts || true')).toEqual([])
    expect(commandWrittenPaths('grep -q nope file.txt && rm user-work.ts; echo ok')).toEqual([])

    const own = ownedBy(repo, ifCmd, 0)
    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(readFileSync(path.join(repo, 'user-work.ts'), 'utf8')).toBe('USER WORK\n')
  })

  it('never overwrites or snapshots a newly gitignored secret file via conditional command', async () => {
    const repo = makeRepo(
      { '.env.example': 'API_KEY=placeholder\n', '.env.local': 'API_KEY=old-dummy\n' },
      '.env.example',
    )
    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, '.gitignore'), '.env.local\n')
    writeFileSync(path.join(repo, '.env.local'), 'API_KEY=REAL_USER_SECRET\n')

    const command = '[ -f .env.local ] || cp .env.example .env.local'
    const own = ownedBy(repo, command, 0)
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
    expect(commandWrittenPaths('git rm -r --cached src')).toEqual([])
    expect(commandWrittenPaths('git mv -n user.ts other.ts')).toEqual([])
    expect(commandWrittenPaths('cp -n template.ts user.ts')).toEqual([])
    expect(commandWrittenPaths('cp -r a b')).toEqual([])
    expect(commandWrittenPaths('mv -n tmp.ts user.ts')).toEqual([])

    expect(
      writtenPaths([
        cmdEvent('c-exit1', 'rm user.ts', 'completed', 1),
        cmdEvent('c-guard', 'test -f does-not-exist && rm user.ts', 'completed', 1),
        cmdEvent('c-started', 'rm pending.ts', 'started'),
      ]),
    ).toEqual([])

    // Legitimate command with `.` as argument (not command position) still works.
    expect(commandWrittenPaths('git add . && rm obsolete.txt')).toEqual(['obsolete.txt'])
  })
})

describe('Finding 3: heredocs, unresolved cd/pushd/git -C, and bash [[ ... ]]', () => {
  it('ignores heredoc bodies while still capturing outer redirect target', async () => {
    const repo = makeRepo({ 'src/main.ts': 'v1\n', 'app/index.ts': 'v1\n' })
    const c0 = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'src/main.ts'), 'USER SRC EDIT\n')
    writeFileSync(path.join(repo, 'app/index.ts'), 'USER APP EDIT\n')

    const command = ["cat <<'EOF' > notes.md", '> src', 'rm -rf app', 'EOF'].join('\n')
    writeFileSync(path.join(repo, 'notes.md'), '> src\nrm -rf app\n')

    const own = ownedBy(repo, command)
    expect(own).toEqual(['notes.md'])

    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(existsSync(path.join(repo, 'notes.md'))).toBe(false)
    expect(readFileSync(path.join(repo, 'src/main.ts'), 'utf8')).toBe('USER SRC EDIT\n')
    expect(readFileSync(path.join(repo, 'app/index.ts'), 'utf8')).toBe('USER APP EDIT\n')
  })

  it('refuses relative paths after variable cd, pushd/popd, unresolved git -C, env -C, and bash [[ ]]', async () => {
    const repo = makeRepo({ 'src/real.ts': 'v1\n' })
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

    const own = ownedBy(repo, 'cd "$TMPDIR" && rm -rf src')
    await restoreSnapshot(repo, c0.commit, undefined, own)
    expect(readFileSync(path.join(repo, 'src/real.ts'), 'utf8')).toBe('USER REAL WORK\n')
    expect(readFileSync(path.join(repo, 'src/new.ts'), 'utf8')).toBe('USER NEW WORK\n')
  })
})

describe('a command that ran in a subfolder', () => {
  const inFolder = (event: WriteEvent, cwd: string): WriteEvent =>
    event.type === 'diff.updated' ? event : { ...event, item: { ...event.item, cwd } }

  it('names the file there, never the one of the same name in the project folder', () => {
    const repo = makeRepo({ 'package.json': '{}\n', 'packages/web/package.json': '{}\n' })
    const own = (...events: WriteEvent[]) =>
      checkoutFiles(repo, writtenPaths(events, new ChatShell(repo, true)))
    const edit = cmdEvent('c2', "sed -i 's/a/b/' package.json")

    expect(own(edit)).toEqual(['package.json'])
    // The engine says where it ran.
    expect(own(inFolder(edit, path.join(repo, 'packages', 'web')))).toEqual([
      'packages/web/package.json',
    ])
    expect(own(inFolder(edit, repo))).toEqual(['package.json'])
    // It does not, and an earlier command went there, also one with a branch.
    const there = ['packages/web/package.json']
    expect(own(cmdEvent('c1', 'cd packages/web && npm test'), edit)).toEqual(there)
    expect(own(cmdEvent('c1', 'cd "packages/web" && npm test || true'), edit)).toEqual(there)
    expect(own(cmdEvent('c1', 'cd packages'), cmdEvent('c3', 'cd ./web'), edit)).toEqual(there)
    expect(own(cmdEvent('c1', 'Set-Location packages/web; rm package.json'))).toEqual(there)
    expect(own(cmdEvent('c1', 'Set-Location packages/web'), edit)).toEqual(there)
    // Nobody can say where this one went.
    expect(own(cmdEvent('c1', 'cd "$(mktemp -d)" && ls'), edit)).toEqual([])
    expect(own(cmdEvent('c1', 'cd packages/gone && ls'), edit)).toEqual([])
    const further = cmdEvent('c3', 'cd packages/web && rm package.json')
    expect(own(cmdEvent('c1', 'cd "$APP_DIR" && ls'), further, edit)).toEqual([])
    expect(own(cmdEvent('c1', 'cd packages/gone && ls'), cmdEvent('c3', 'cd ..'), edit)).toEqual([])
    // Where a command names the whole path, or goes back, it is certain again.
    expect(
      own(
        cmdEvent('c1', 'cd packages/web'),
        cmdEvent('c3', `rm '${path.join(repo, 'packages', 'web', 'package.json')}'`),
      ),
    ).toEqual(['packages/web/package.json'])
    expect(
      own(cmdEvent('c1', 'cd packages/web'), cmdEvent('c3', `cd '${repo}' && ls`), edit),
    ).toEqual(['package.json'])
    const home = ['package.json']
    expect(own(cmdEvent('c1', 'cd packages/web && ls && cd ../..'), edit)).toEqual(home)
    expect(own(cmdEvent('c1', 'cd packages/web'), cmdEvent('c3', 'cd ../..'), edit)).toEqual(home)
    // The engine started again, and says so or the next command does.
    const web = cmdEvent('c1', 'cd packages/web')
    expect(own(web, inFolder(cmdEvent('c3', 'ls'), repo), edit)).toEqual(home)
    expect(own(web, cmdEvent('c3', 'cd packages/web && rm package.json'))).toEqual(there)
    // It stays where it was when a command fails, in brackets, and outside the project.
    expect(own(cmdEvent('c1', 'cd packages/web && false', 'completed', 1), edit)).toEqual(home)
    expect(own(cmdEvent('c1', '(cd "$(mktemp -d)" && ls)'), edit)).toEqual(home)
    expect(own(cmdEvent('c1', 'cd missing && ls', 'completed', 1), edit)).toEqual(home)
    expect(own(cmdEvent('c1', 'cd .. && ls'), edit)).toEqual(home)
    expect(own(cmdEvent('c1', `cd '${os.tmpdir()}' && ls`), edit)).toEqual(home)
    expect(own(cmdEvent('c1', 'cd && ls'), edit)).toEqual(home)
    // Sent to the background: its own files are where it went, and the shell stays.
    const behind = (command: string, id = 'c1'): WriteEvent => {
      const event = cmdEvent(id, command)
      return event.type === 'diff.updated'
        ? event
        : { ...event, item: { ...event.item, background: true } }
    }
    expect(own(behind('cd packages/web && npm run dev'), edit)).toEqual(home)
    expect(own(behind('cd packages/web && rm package.json'))).toEqual(there)
    expect(own(cmdEvent('c0', 'cd packages/web'), behind('cd ../.. && ls'), edit)).toEqual(there)
    // Stored before commands said so, it is told by what Claude Code answered to it.
    const answering = (text: string): WriteEvent => {
      const event = cmdEvent('c1', 'cd packages/web && npm run dev')
      return event.type === 'diff.updated' ? event : { ...event, item: { ...event.item, text } }
    }
    for (const answer of [
      'Command running in background with ID: b1. Output is being written to: b1.output',
      'ready\nCommand was manually backgrounded by user with ID: b1. Output is being written to: b1',
      'Command did not complete within its 120s timeout and was moved to the background (ID: b1).',
    ])
      expect(own(answering(answer), edit)).toEqual(home)
    expect(own(answering('ready in 312 ms'), edit)).toEqual(there)
    // The first one of a new engine process says that the shell is back in the project folder.
    for (const line of ['npm run dev', 'cd packages/web && npm run dev'])
      expect(own(web, inFolder(behind(line, 'c3'), repo), edit)).toEqual(home)
    // One that failed there, as it has no such folder in it, left the shell where it was.
    expect(own(web, cmdEvent('c3', 'cd packages/web && ls', 'completed', 1), edit)).toEqual(there)
    // Reported twice, it still ran once.
    const moving = cmdEvent('c1', 'cd packages/web && rm package.json')
    expect(own(moving, moving)).toEqual(['packages/web/package.json'])
  })

  it('counts for that command alone where the engine starts each in the project folder', () => {
    const repo = makeRepo({ 'package.json': '{}\n', 'packages/web/package.json': '{}\n' })
    const own = (...events: WriteEvent[]) =>
      checkoutFiles(repo, writtenPaths(events, new ChatShell(repo)))
    expect(own(cmdEvent('c1', 'cd packages/web && rm package.json'))).toEqual([
      'packages/web/package.json',
    ])
    expect(
      own(cmdEvent('c1', 'cd packages/web && npm test'), cmdEvent('c2', 'rm package.json')),
    ).toEqual(['package.json'])
  })

  it.runIf(process.platform === 'win32')('knows a folder as Git Bash writes it', () => {
    const repo = makeRepo({ 'a.txt': 'a\n' })
    const bash = repo
      .replaceAll('\\', '/')
      .replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)
    expect(checkoutFiles(repo, commandWrittenPaths(`cd '${bash}' && rm a.txt`))).toEqual(['a.txt'])
    expect(checkoutFiles(repo, commandWrittenPaths(`rm '${bash}/a.txt'`))).toEqual(['a.txt'])
  })
})

describe('Finding 5: S001 rename guard and strict 50% / verified-folder-move rules', () => {
  it('refuses patchSince when an added file has an unpaired deleted file without verified rename match, and succeeds when shell mv provides exact ownership', async () => {
    const repo = makeRepo({ 'file.txt': 'hello\n' })
    const c0 = await takeSnapshot(repo)
    renameSync(path.join(repo, 'file.txt'), path.join(repo, 'renamed.txt'))
    writeFileSync(path.join(repo, 'renamed.txt'), 'hello world\nextra line\n')

    // Without the shell `mv` source, similarity is 0% (<50%): refuse with recovery snapshot commit
    // instead of emitting a destructive `new file` patch that would delete the only remaining copy.
    await expect(patchSince(repo, c0.commit, ['renamed.txt'])).rejects.toThrow(
      /Refusing to build an undo patch.*renamed\.txt.*file\.txt.*snapshot [a-f0-9]{40}/,
    )
    await expect(
      restoreSnapshot(repo, c0.commit, undefined, ['renamed.txt'], { guardUnpairedMoves: true }),
    ).rejects.toThrow('only copy')
    expect(readFileSync(path.join(repo, 'renamed.txt'), 'utf8')).toBe('hello world\nextra line\n')

    // With shell `mv file.txt renamed.txt` recorded, exact ownership covers both files and Undo works.
    const own = checkoutFiles(
      repo,
      writtenPaths([
        cmdEvent('c1', 'mv file.txt renamed.txt'),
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
    const boilerplate =
      [
        'import { z } from "zod"',
        'import path from "node:path"',
        'import { readFile } from "node:fs/promises"',
        'export const VERSION = 1',
        'export function alpha() { return 1 }',
        'export function beta() { return 2 }',
      ].join('\n') + '\n'
    const repo = makeRepo({ 'user-deleted.ts': boilerplate })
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
    const repo = makeRepo({
      'src/old/helper.ts': 'export const helper = () => 123\n',
      'src/old/index.ts': 'OLD INDEX CONTENT\n',
      'src/new/existing.ts': 'already here\n',
    })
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

describe('files that went away while the chat worked', () => {
  it('do not stop a restore or an undo patch when no added file can be their copy', async () => {
    const repo = makeRepo({ 'src/a.ts': 'a\n', 'src/b.ts': 'b\n', 'docs/old.md': 'old\n' })
    const c0 = await takeSnapshot(repo)
    for (const file of ['src/a.ts', 'src/b.ts', 'docs/old.md']) rmSync(path.join(repo, file))
    writeFileSync(path.join(repo, 'src/new.ts'), 'new\n')

    await expect(patchSince(repo, c0.commit, ['src/new.ts'])).resolves.toContain('src/new.ts')
    await restoreSnapshot(repo, c0.commit, undefined, ['src/new.ts'], { guardUnpairedMoves: true })
    expect(existsSync(path.join(repo, 'src/new.ts'))).toBe(false)
    // Whoever deleted them, the chat did not say it did.
    expect(existsSync(path.join(repo, 'src/a.ts'))).toBe(false)
  })

  it('stop it when one of them may have been moved and rewritten', async () => {
    const repo = makeRepo({ 'src/tool.ts': 'a\n', 'src/b.ts': 'b\n' })
    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'src'), { recursive: true })
    mkdirSync(path.join(repo, 'lib'))
    writeFileSync(path.join(repo, 'lib/tool.ts'), 'all new words\n')
    await expect(
      restoreSnapshot(repo, c0.commit, undefined, ['lib/tool.ts'], { guardUnpairedMoves: true }),
    ).rejects.toThrow('"src/tool.ts" is missing and "lib/tool.ts" may be its only copy')
  })

  it('do not stop it for a name that many folders have', async () => {
    const repo = makeRepo({ 'src/a/index.ts': 'a\n', 'src/b/index.ts': 'b\n' })
    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'src/a'), { recursive: true })
    mkdirSync(path.join(repo, 'src/new'))
    writeFileSync(path.join(repo, 'src/new/index.ts'), 'all new words\n')

    const own = ['src/new/index.ts']
    await expect(patchSince(repo, c0.commit, own)).resolves.toContain('src/new/index.ts')
    await restoreSnapshot(repo, c0.commit, undefined, own, { guardUnpairedMoves: true })
    expect(existsSync(path.join(repo, 'src/new/index.ts'))).toBe(false)
  })

  it('come back with the folder a command removed', async () => {
    const repo = makeRepo({ 'src/old/a.ts': 'a\n', 'src/old/deep/b.ts': 'b\n', 'src/c.ts': 'c\n' })
    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'src/old'), { recursive: true })
    writeFileSync(path.join(repo, 'src/c.ts'), 'edited\n')

    const own = ownedBy(repo, 'rm -rf src/old')
    expect(own).toEqual(['src/old/'])
    expect((await changedSinceFor(repo, c0.commit, own)).sort()).toEqual([
      'src/old/a.ts',
      'src/old/deep/b.ts',
    ])
    await restoreSnapshot(repo, c0.commit, undefined, own, { guardUnpairedMoves: true })
    const read = (file: string) => readFileSync(path.join(repo, file), 'utf8')
    expect(read('src/old/a.ts')).toBe('a\n')
    expect(read('src/old/deep/b.ts')).toBe('b\n')
    expect(read('src/c.ts')).toBe('edited\n')
  })

  const files = {
    'src/c.ts': 'c\n',
    'src/old/__init__.py': '',
    'src/old/a.ts': 'first file\n',
    'src/old/deep/__init__.py': '',
    'src/old/deep/b.ts': 'second file\n',
  }
  const write = (repo: string, file: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
    writeFileSync(path.join(repo, file), text)
  }
  const move = (repo: string, from: string, to: string) =>
    renameSync(path.join(repo, from), path.join(repo, to))
  const remove = (repo: string) => rmSync(path.join(repo, 'src/old'), { recursive: true })
  const cases: { when: string; change: (repo: string) => void; own: string[]; theirs?: string }[] =
    [
      {
        when: 'the chat wrote there again',
        change: (repo) => {
          remove(repo)
          write(repo, 'src/old/new.ts', 'all new words\n')
          write(repo, 'src/old/a.ts', 'written again\n')
        },
        own: ['src/old/', 'src/old/new.ts', 'src/old/a.ts'],
      },
      {
        when: 'Git left what it ignores',
        // What Git ignores stays when `git rm -r` takes the folder.
        change: (repo) => {
          write(repo, '.git/info/exclude', 'node_modules\n')
          remove(repo)
          write(repo, 'src/old/node_modules/x.js', 'x\n')
        },
        own: ['src/old/'],
        theirs: 'src/old/node_modules/x.js',
      },
      {
        when: 'the chat moved a file out before',
        change: (repo) => {
          move(repo, 'src/old/a.ts', 'src/a.ts')
          remove(repo)
        },
        own: ['src/old/a.ts', 'src', 'src/old/'],
      },
      {
        when: 'the chat moved a folder out before',
        change: (repo) => {
          move(repo, 'src/old/deep', 'src/deep')
          remove(repo)
        },
        own: ['src/old/deep', 'src', 'src/old/'],
      },
      {
        when: 'the chat copied a file out before',
        change: (repo) => {
          remove(repo)
          write(repo, 'src/a.ts', 'first file\n')
        },
        own: ['src', 'src/old/'],
        theirs: 'src/a.ts',
      },
      {
        when: 'the chat put a file of its own in its place',
        change: (repo) => {
          remove(repo)
          write(repo, 'src/old', 'a file now\n')
        },
        own: ['src/old/', 'src/old'],
      },
      {
        when: 'an empty file came up elsewhere',
        change: (repo) => {
          remove(repo)
          write(repo, 'src/other/__init__.py', '')
        },
        own: ['src/old/'],
        theirs: 'src/other/__init__.py',
      },
    ]
  it.each(cases)('come back when $when', async ({ change, own, theirs }) => {
    const repo = makeRepo(files)
    const c0 = await takeSnapshot(repo)
    change(repo)
    expect(await patchSince(repo, c0.commit, own)).toMatch(/^-(?:first|second) file/m)
    await restoreSnapshot(repo, c0.commit, undefined, own, { guardUnpairedMoves: true })
    if (theirs) {
      expect(existsSync(path.join(repo, theirs))).toBe(true)
      rmSync(path.join(repo, theirs))
    }
    expect(await changedSinceFor(repo, c0.commit)).toEqual([])
  })

  const later: [string, (repo: string) => void][] = [
    ['made again', (repo) => write(repo, 'src/old/a.ts', 'written by someone else\n')],
    ['replaced by a file', (repo) => write(repo, 'src/old', 'a file now\n')],
    ['moved before', (repo) => write(repo, 'src/new/a.ts', 'first file\n')],
  ]
  it.each(later)('stay away when the removed folder was %s', async (_when, change) => {
    const repo = makeRepo(files)
    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'src/old'), { recursive: true })
    change(repo)
    const now = await takeSnapshot(repo)
    const own = ownedBy(repo, 'rm -rf src/old')
    expect(await changedSinceFor(repo, c0.commit, own)).toEqual([])
    await restoreSnapshot(repo, c0.commit, undefined, own, { guardUnpairedMoves: true })
    expect((await takeSnapshot(repo)).commit).toBe(now.commit)
  })

  it('come back with a folder that was moved to where a removed one stood', async () => {
    const repo = makeRepo({
      'src/old/a.ts': 'first file\n',
      'src/old/b.ts': 'second file\n',
      'lib/old/a.ts': 'third words\n',
    })
    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'lib/old'), { recursive: true })
    renameSync(path.join(repo, 'src/old'), path.join(repo, 'lib/old'))

    const own = ownedBy(repo, 'rm -rf lib/old && mv src/old lib')
    await restoreSnapshot(repo, c0.commit, undefined, own, { guardUnpairedMoves: true })
    expect(await changedSinceFor(repo, c0.commit)).toEqual([])
  })

  it('stay away when something of the person took the place of a folder above', async () => {
    const repo = makeRepo({ 'src/old/a.ts': 'first file\n' })
    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'src'), { recursive: true })
    writeFileSync(path.join(repo, 'src'), 'mine\n')

    const own = ['src/old/', 'src/old']
    expect(await changedSinceFor(repo, c0.commit, own)).toEqual([])
    await restoreSnapshot(repo, c0.commit, undefined, own, { guardUnpairedMoves: true })
    expect(readFileSync(path.join(repo, 'src'), 'utf8')).toBe('mine\n')
  })

  it('are named when a file goes to the folder the shell stands in', () => {
    expect(commandWrittenPaths('mv old/keep.ts .')).toEqual(['old/keep.ts', 'keep.ts'])
    expect(commandWrittenPaths('cd src && mv old/keep.ts ..')).toEqual([
      'src/old/keep.ts',
      'keep.ts',
    ])
    expect(commandWrittenPaths('mv keep.ts ..')).toEqual(['keep.ts'])
    // One of the person's own, from elsewhere: a Restore must not delete it.
    expect(commandWrittenPaths('mv ~/Downloads/logo.png .')).toEqual([])
    expect(commandWrittenPaths('mv ../logo.png .')).toEqual([])
  })

  it('are a move when its command names the folder with a slash at the end', async () => {
    const repo = makeRepo({ 'src/old/a.ts': 'first file\n', 'src/old/deep/b.ts': 'second file\n' })
    const c0 = await takeSnapshot(repo)
    renameSync(path.join(repo, 'src/old'), path.join(repo, 'src/new'))

    for (const command of ['mv src/old/ src/new', 'git mv src/old/ src/new'])
      expect(ownedBy(repo, command)).toEqual(['src/old', 'src/new'])
    const own = ownedBy(repo, 'mv src/old/ src/new')
    expect(await patchSince(repo, c0.commit, own)).toContain('rename from src/old/deep/b.ts')
    await restoreSnapshot(repo, c0.commit, undefined, own, { guardUnpairedMoves: true })
    expect(readFileSync(path.join(repo, 'src/old/deep/b.ts'), 'utf8')).toBe('second file\n')
    expect(existsSync(path.join(repo, 'src/new/deep/b.ts'))).toBe(false)
  })

  it('are in the undo patch of a turn that removed their folder and wrote another file', async () => {
    const repo = makeRepo({ 'src/old/a.ts': 'a\n', 'src/old/deep/b.ts': 'b\n' })
    const c0 = await takeSnapshot(repo)
    rmSync(path.join(repo, 'src/old'), { recursive: true })
    writeFileSync(path.join(repo, 'src/new.ts'), 'all new words\n')

    const patch = await patchSince(repo, c0.commit, ['src/new.ts', 'src/old/'])
    for (const file of ['src/new.ts', 'src/old/a.ts', 'src/old/deep/b.ts'])
      expect(patch).toContain(`diff --git a/${file} b/${file}`)
  })

  it('are named by every way to remove a folder', () => {
    expect(commandWrittenPaths('git rm -r src')).toEqual(['src/'])
    expect(commandWrittenPaths('rm -rf -- src/ lib')).toEqual(['src/', 'lib/'])
    expect(commandWrittenPaths('Remove-Item -Recurse -Force src\\old')).toEqual(['src/old/'])
    expect(commandWrittenPaths('Remove-Item a.ts,b.ts')).toEqual(['a.ts/', 'b.ts/'])
    expect(commandWrittenPaths('Remove-Item src -Recurse -WhatIf')).toEqual([])
    expect(commandWrittenPaths('rm -rf "$OUT" dist/*')).toEqual([])
  })
})

describe('Finding 6 & 7: S048 oversized dir collisions and isolated temporary Git objects', () => {
  it('refuses restore when an oversized untracked file sits inside a directory that replaced a checkpoint file', async () => {
    const repo = makeRepo({ weights: 'small file at C0\n' })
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
    const repo = makeRepo({ 'weights/config.json': '{}\n' })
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
    const repo = makeRepo({ 'a.txt': 'v1\n' })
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
    const repo = makeRepo({ 'in/one.txt': 'original\n', 'out/one.txt': 'original\n' })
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

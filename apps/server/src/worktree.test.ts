import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DubiousOwnership } from './git-ownership.js'
import {
  carryUncommittedChanges,
  createWorktree,
  checkoutState,
  hasUncommittedChanges,
  ignoredCheckoutFiles,
  isLeftover,
  isRepository,
  NotARepository,
  removeWorktree,
  WorktreeDirty,
} from './worktree.js'

/**
 * Against a real repository in a temp directory.
 *
 * Mocking git here would test that we can spell its arguments, which is not
 * the part that goes wrong. What goes wrong is worktrees left behind by a
 * crash, and removals that quietly discard an agent's work.
 */

let repo: string
let root: string

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, windowsHide: true }).toString()

beforeEach(() => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'harness-wt-'))
  repo = path.join(base, 'repo')
  root = path.join(base, 'worktrees')

  execFileSync('git', ['init', '-b', 'main', repo], { windowsHide: true })
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'config', 'user.name', 'Test')
  writeFileSync(path.join(repo, 'file.txt'), 'original\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'first')
})

afterEach(() => {
  rmSync(path.dirname(repo), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** A library of its own, committed to the repository as the submodule `lib`. */
function addSubmodule() {
  const library = path.join(path.dirname(repo), 'library')
  mkdirSync(library)
  git(library, 'init', '-q')
  git(library, 'config', 'user.email', 'test@example.com')
  git(library, 'config', 'user.name', 'Test')
  writeFileSync(path.join(library, 'part.txt'), 'one\n')
  git(library, 'add', '.')
  git(library, 'commit', '-q', '-m', 'library')
  const local = ['-c', 'protocol.file.allow=always']
  git(repo, ...local, 'submodule', 'add', '-q', library, 'lib')
  git(repo, 'commit', '-q', '-m', 'add lib')
  return { local }
}

describe('createWorktree', () => {
  it('starts from a named branch without switching the shared checkout', async () => {
    git(repo, 'branch', 'chosen')
    writeFileSync(path.join(repo, 'file.txt'), 'main advanced\n')
    git(repo, 'commit', '-am', 'advance main')
    const before = git(repo, 'rev-parse', 'HEAD')
    const worktree = await createWorktree(repo, 'thread-from-chosen', root, 'chosen')
    expect(git(worktree.path, 'show', 'HEAD:file.txt')).toBe('original\n')
    expect(git(repo, 'branch', '--show-current').trim()).toBe('main')
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before)
    await expect(createWorktree(repo, 'thread-invalid-ref', root, '--orphan')).rejects.toThrow(
      /unknown local branch/,
    )
  })
  it('starts from a branch that shares its name with a tag', async () => {
    git(repo, 'branch', 'release')
    git(repo, 'tag', 'release')
    const worktree = await createWorktree(repo, 'thread-from-release', root, 'release')
    expect(git(worktree.path, 'show', 'HEAD:file.txt')).toBe('original\n')
  })

  it('leaves nothing behind when git is stopped while it writes the checkout', async () => {
    // The user's own settings, which the app keeps: a filter that never comes to an end.
    const settings = path.join(path.dirname(repo), 'user.gitconfig')
    writeFileSync(settings, '[filter "stuck"]\n\tsmudge = sleep 600\n\tclean = cat\n')
    writeFileSync(path.join(repo, '.gitattributes'), 'file.txt filter=stuck\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'filtered')
    const before = git(repo, 'for-each-ref')
    vi.stubEnv('GIT_CONFIG_GLOBAL', settings)
    try {
      await expect(
        createWorktree(repo, 'thread-b11111111111', root, undefined, 8_000),
      ).rejects.toThrow(/did not finish/)
    } finally {
      vi.unstubAllEnvs()
    }

    expect(existsSync(path.join(root, 'b11111111111'))).toBe(false)
    expect(git(repo, 'for-each-ref')).toBe(before)
    expect(git(repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1)
    // The same chat id works at the next try.
    expect((await createWorktree(repo, 'thread-b11111111111', root)).branch).toBe(
      'harness/b11111111111',
    )
  }, 120_000)

  it('keeps a branch that was there before a failed creation', async () => {
    git(repo, 'branch', 'harness/c11111111111')
    await expect(createWorktree(repo, 'thread-c11111111111', root)).rejects.toThrow(/exists/)
    expect(git(repo, 'branch', '--list', 'harness/c11111111111')).toContain('c11111111111')
  })

  it('gives the session a checkout of its own on its own branch', async () => {
    const worktree = await createWorktree(repo, 'codex-aaaa-bbbb-cccc', root)

    expect(existsSync(path.join(worktree.path, 'file.txt'))).toBe(true)
    expect(worktree.branch).toMatch(/^harness\//)
    // Edits in the worktree must not appear in the main checkout — that is the
    // entire point of isolating a session.
    writeFileSync(path.join(worktree.path, 'file.txt'), 'changed by agent\n')
    expect(git(repo, 'status', '--porcelain')).toBe('')
  })

  it('keeps a nested project folder as the work path inside the checkout', async () => {
    const nested = path.join(repo, 'apps', 'web')
    mkdirSync(nested, { recursive: true })
    writeFileSync(path.join(nested, 'index.ts'), 'export {}\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'nested')
    mkdirSync(path.join(repo, 'untracked'))

    const worktree = await createWorktree(nested, 'thread-nested-1111', root)
    const missing = await createWorktree(path.join(repo, 'untracked'), 'thread-nested-2222', root)

    expect(worktree.workPath).toBe(path.join(worktree.path, 'apps', 'web'))
    expect(existsSync(path.join(worktree.workPath!, 'index.ts'))).toBe(true)
    expect(missing.workPath).toBe(missing.path)
  })

  it('gives two sessions separate checkouts and separate branches', async () => {
    const a = await createWorktree(repo, 'thread-aaaaaaaaaaaa', root)
    const b = await createWorktree(repo, 'thread-bbbbbbbbbbbb', root)

    expect(a.path).not.toBe(b.path)
    expect(a.branch).not.toBe(b.branch)
  })

  it('refuses a folder that is not a repository, in words that say why', async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), 'harness-plain-'))
    await expect(createWorktree(plain, 'thread-1', root)).rejects.toBeInstanceOf(NotARepository)
    rmSync(plain, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  it('says git refuses a repository another user owns, not that there is none', async () => {
    // Git's own test switch refuses the repository as if another account owned
    // it, and an empty global config keeps this machine's safe.directory out.
    const config = path.join(path.dirname(repo), 'empty.gitconfig')
    writeFileSync(config, '')
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    vi.stubEnv('GIT_CONFIG_GLOBAL', config)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    try {
      const refused = await createWorktree(repo, 'thread-owner-0001', root).catch(
        (error: unknown) => error,
      )
      expect(refused).toBeInstanceOf(DubiousOwnership)
      expect((refused as DubiousOwnership).message).toContain(repo)
      expect((refused as DubiousOwnership).fix).toMatch(
        /^git config --global --add safe\.directory /,
      )
      expect(existsSync(root)).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('recovers from a worktree that a crash left registered but gone', async () => {
    const worktree = await createWorktree(repo, 'thread-cccccccccccc', root)
    // Simulate the crash: directory deleted, git still believes in it.
    rmSync(worktree.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })

    // Starting a session on that path again must work rather than failing with
    // an error about our own leftovers.
    const again = await createWorktree(repo, 'thread-dddddddddddd', root)
    expect(existsSync(again.path)).toBe(true)
  })
})

describe('removeWorktree', () => {
  it.runIf(process.platform === 'win32')(
    'says that a program still has the folder open',
    async () => {
      const worktree = await createWorktree(repo, 'thread-abababababab', root)
      const inside = spawn(
        process.execPath,
        ['-e', 'console.log(1); setTimeout(() => {}, 90000)'],
        {
          cwd: worktree.path,
          windowsHide: true,
        },
      )
      try {
        await new Promise((resolve) => inside.stdout.once('data', resolve))
        await expect(removeWorktree(worktree)).rejects.toThrow(/still has its folder open/)
      } finally {
        const gone = new Promise((resolve) => inside.once('exit', resolve))
        inside.kill()
        await gone
      }
      // Closed: the rest goes.
      await removeWorktree(worktree, false, true)
      expect(existsSync(worktree.path)).toBe(false)
    },
    60_000,
  )

  it('refuses when the agent left uncommitted work', async () => {
    const worktree = await createWorktree(repo, 'thread-eeeeeeeeeeee', root)
    writeFileSync(path.join(worktree.path, 'file.txt'), 'work nobody has seen\n')

    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)
    // Refusing has to actually leave it alone.
    expect(existsSync(worktree.path)).toBe(true)
  })

  it('discards it only when explicitly told to', async () => {
    const worktree = await createWorktree(repo, 'thread-ffffffffffff', root)
    writeFileSync(path.join(worktree.path, 'file.txt'), 'work nobody has seen\n')

    await removeWorktree(worktree, true)
    expect(existsSync(worktree.path)).toBe(false)
  })

  it('removes a clean worktree without being asked twice', async () => {
    const worktree = await createWorktree(repo, 'thread-111111111111', root)
    await removeWorktree(worktree)
    expect(existsSync(worktree.path)).toBe(false)
  })

  it('keeps the branch, because it holds what the agent committed', async () => {
    const worktree = await createWorktree(repo, 'thread-222222222222', root)
    writeFileSync(path.join(worktree.path, 'file.txt'), 'a real change\n')
    git(worktree.path, 'add', '.')
    git(worktree.path, 'commit', '-m', 'agent work')

    await removeWorktree(worktree)

    // Removing the scaffolding must not throw away the work.
    expect(git(repo, 'branch', '--list', worktree.branch).trim()).toContain(worktree.branch)
  })

  it('never deletes the checkout when git refuses for a reason other than absence', async () => {
    // git refuses `worktree remove` for two very different reasons: the
    // directory is gone (fine, the caller's goal already holds) and the
    // checkout still holds work (absolutely not fine). Treating every failure
    // as the first one meant a user who declined to discard lost the work
    // anyway. Simulated here by removing the repo's registration so the
    // command fails while the directory — and its contents — still exist.
    const worktree = await createWorktree(repo, 'thread-555555555555', root)
    const keepMe = path.join(worktree.path, 'unsaved.txt')
    writeFileSync(keepMe, 'work nobody has seen\n')
    rmSync(path.join(repo, '.git', 'worktrees'), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    })

    await expect(removeWorktree(worktree, true)).rejects.toThrow()
    expect(existsSync(keepMe)).toBe(true)
  })

  it('finishes a removal that git began and gave up on', async () => {
    const worktree = await createWorktree(repo, 'thread-888888888888', root)
    // What git leaves when a file was still open: it has forgotten the checkout.
    rmSync(path.join(repo, '.git', 'worktrees'), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    })

    writeFileSync(path.join(worktree.path, 'new.txt'), 'written since the failed removal')
    await expect(removeWorktree(worktree, false, true)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(path.join(worktree.path, 'new.txt'))).toBe(true)
    await removeWorktree(worktree, true, true)
    expect(existsSync(worktree.path)).toBe(false)
  })

  it('clears bare folders left by a failed removal without asking', async () => {
    const worktree = await createWorktree(repo, 'thread-777777777777', root)
    git(repo, 'worktree', 'remove', '--force', worktree.path)
    mkdirSync(path.join(worktree.path, 'src', 'deep'), { recursive: true })

    await removeWorktree(worktree, false, true)
    expect(existsSync(worktree.path)).toBe(false)
  })

  it('does not take a checkout git still has for the rest of a removal', async () => {
    const worktree = await createWorktree(repo, 'thread-999999999999', root)
    writeFileSync(path.join(worktree.path, 'file.txt'), 'work nobody has seen\n')

    await expect(removeWorktree(worktree, false, true)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(worktree.path)).toBe(true)
  })

  it('removes a clean checkout with a submodule, and keeps one with work in it', async () => {
    const lib = addSubmodule()
    const worktree = await createWorktree(repo, 'thread-a11111111111', root)
    git(worktree.path, ...lib.local, 'submodule', 'update', '-q', '--init')
    const inside = path.join(worktree.path, 'lib')
    git(
      inside,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'only here',
    )
    // Back where the branch has it: git's status is clean, the commit is on a branch of its own.
    git(inside, 'branch', 'mine')
    git(inside, 'checkout', '-q', '--detach', 'HEAD~1')
    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)

    git(inside, 'branch', '-D', 'mine')
    await removeWorktree(worktree)
    expect(existsSync(worktree.path)).toBe(false)
  }, 120_000)

  it('succeeds when the directory is already gone', async () => {
    const worktree = await createWorktree(repo, 'thread-333333333333', root)
    rmSync(worktree.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })

    // The outcome the caller wanted is already true; erroring would be pedantry.
    await expect(removeWorktree(worktree, true)).resolves.toBeUndefined()
  })

  it('refuses unforced removal when detached HEAD has commits outside any ref (S003)', async () => {
    const worktree = await createWorktree(repo, 'thread-s003-detached1', root)
    git(worktree.path, 'checkout', '-q', '--detach')
    // Detached at a commit already on main: clean and removable.
    expect(await checkoutState(worktree.path)).toBe('clean')

    writeFileSync(path.join(worktree.path, 'detached.txt'), 'only on detached HEAD\n')
    git(worktree.path, 'add', 'detached.txt')
    git(worktree.path, 'commit', '-q', '-m', 'detached work')
    expect(git(worktree.path, 'status', '--porcelain')).toBe('')

    expect(await checkoutState(worktree.path)).toBe('dirty')
    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(worktree.path)).toBe(true)

    // Confirmed discard removes it.
    await removeWorktree(worktree, true)
    expect(existsSync(worktree.path)).toBe(false)
  })

  it('blocks unforced removal during an unfinished git operation even with a clean tree (S003)', async () => {
    const worktree = await createWorktree(repo, 'thread-s003-rebase01', root)
    const gitDir = git(worktree.path, 'rev-parse', '--absolute-git-dir').trim()
    mkdirSync(path.join(gitDir, 'rebase-merge'), { recursive: true })
    expect(git(worktree.path, 'status', '--porcelain')).toBe('')

    expect(await checkoutState(worktree.path)).toBe('dirty')
    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(worktree.path)).toBe(true)

    rmSync(path.join(gitDir, 'rebase-merge'), { recursive: true, force: true })
    expect(await checkoutState(worktree.path)).toBe('clean')
    await removeWorktree(worktree)
    expect(existsSync(worktree.path)).toBe(false)
  })

  it('detects untracked files and refuses unforced removal under status.showUntrackedFiles=no (S004)', async () => {
    git(repo, 'config', 'status.showUntrackedFiles', 'no')
    const worktree = await createWorktree(repo, 'thread-s004-untrack1', root)
    mkdirSync(path.join(worktree.path, 'src'), { recursive: true })
    writeFileSync(path.join(worktree.path, 'src', 'new-feature.ts'), 'export const x = 1\n')
    // Plain git status hides it under this config.
    expect(git(worktree.path, 'status', '--porcelain')).toBe('')

    expect(await checkoutState(worktree.path)).toBe('dirty')
    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(path.join(worktree.path, 'src', 'new-feature.ts'))).toBe(true)
  })

  it('removes a worktree through its common git dir when its linked-worktree project was removed (S040)', async () => {
    const linkedProject = path.join(path.dirname(repo), 'linked-project')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature-a', linkedProject)
    const worktree = await createWorktree(linkedProject, 'thread-s040-linked01', root)
    // Remove the linked worktree project while the main repo remains.
    git(repo, 'worktree', 'remove', linkedProject)
    expect(existsSync(linkedProject)).toBe(false)
    expect(await isLeftover(worktree)).toBe(false)

    // Dirty work still blocks unforced removal.
    writeFileSync(path.join(worktree.path, 'unsaved.txt'), 'keep\n')
    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(worktree.path)).toBe(true)

    // Clean worktree removes cleanly without force via the live main repo.
    rmSync(path.join(worktree.path, 'unsaved.txt'))
    await removeWorktree(worktree)
    expect(existsSync(worktree.path)).toBe(false)
    expect(git(repo, 'branch', '--list', worktree.branch)).toContain(worktree.branch)
  })

  it('removes an orphaned worktree on confirmed force when its project folder moved or was deleted (S040)', async () => {
    const worktree = await createWorktree(repo, 'thread-s040-moved001', root)
    const movedRepo = path.join(path.dirname(repo), 'repo-moved')
    rmSync(movedRepo, { recursive: true, force: true })
    // Move the project folder away so worktree.repoPath no longer exists.
    const { renameSync } = await import('node:fs')
    renameSync(repo, movedRepo)

    expect(await checkoutState(worktree.path)).toBe('unknown')
    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(worktree.path)).toBe(true)

    await removeWorktree(worktree, true)
    expect(existsSync(worktree.path)).toBe(false)
  })

  it('removes an orphaned worktree on confirmed force when a fresh repo replaces the project path (S040)', async () => {
    const worktree = await createWorktree(repo, 'thread-s040-reclone1', root)
    rmSync(repo, { recursive: true, force: true })
    execFileSync('git', ['init', '-b', 'main', repo], { windowsHide: true })
    git(repo, 'config', 'user.email', 'test@example.com')
    git(repo, 'config', 'user.name', 'Test')
    writeFileSync(path.join(repo, 'fresh.txt'), 'cloned anew\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'fresh')

    expect(await checkoutState(worktree.path)).toBe('unknown')
    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(worktree.path)).toBe(true)

    await removeWorktree(worktree, true)
    expect(existsSync(worktree.path)).toBe(false)
  })

  it('warns on unforced removal and removes on force when .git was replaced with git init (S040)', async () => {
    const worktree = await createWorktree(repo, 'thread-s040-reinit01', root)
    rmSync(path.join(worktree.path, '.git'), { force: true })
    execFileSync('git', ['init', '-b', 'main', worktree.path], { windowsHide: true })
    git(worktree.path, 'config', 'user.email', 'test@example.com')
    git(worktree.path, 'config', 'user.name', 'Test')
    git(worktree.path, 'add', '.')
    git(worktree.path, 'commit', '-q', '-m', 'standalone')

    expect(await checkoutState(worktree.path, { linked: true })).toBe('dirty')
    await expect(removeWorktree(worktree)).rejects.toBeInstanceOf(WorktreeDirty)
    expect(existsSync(worktree.path)).toBe(true)

    await removeWorktree(worktree, true)
    expect(existsSync(worktree.path)).toBe(false)
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(worktree.path)
  })

  it('never deletes an arbitrary unregistered non-git folder even with force and missing repoPath (S040)', async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), 'harness-plain-orphan-'))
    try {
      writeFileSync(path.join(plain, 'keep.txt'), 'precious\n')
      await expect(
        removeWorktree(
          {
            path: plain,
            branch: 'harness/does-not-exist',
            repoPath: path.join(path.dirname(repo), 'nonexistent-repo'),
          },
          true,
        ),
      ).rejects.toThrow()
      expect(existsSync(path.join(plain, 'keep.txt'))).toBe(true)
    } finally {
      rmSync(plain, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('ignoredCheckoutFiles (S005)', () => {
  it('detects reported and command-written ignored files while skipping pure caches and tracked files', async () => {
    writeFileSync(
      path.join(repo, '.gitignore'),
      [
        'reports/',
        'output/',
        '.env.local',
        '*.db',
        '__pycache__/',
        '.DS_Store',
        'tracked.log',
      ].join('\n') + '\n',
    )
    writeFileSync(path.join(repo, 'tracked.log'), 'already tracked\n')
    git(repo, 'add', '.gitignore')
    git(repo, 'add', '-f', 'tracked.log')
    git(repo, 'commit', '-q', '-m', 'ignore rules')

    const worktree = await createWorktree(repo, 'thread-s005-ignored1', root)
    expect(await ignoredCheckoutFiles(worktree.path)).toEqual([])

    mkdirSync(path.join(worktree.path, 'reports'), { recursive: true })
    writeFileSync(path.join(worktree.path, 'reports', 'audit.md'), '# Audit\n')
    mkdirSync(path.join(worktree.path, 'output'), { recursive: true })
    writeFileSync(path.join(worktree.path, 'output', 'results.db'), 'sqlite\n')
    writeFileSync(path.join(worktree.path, '.env.local'), 'SECRET=1\n')
    mkdirSync(path.join(worktree.path, '__pycache__'), { recursive: true })
    writeFileSync(path.join(worktree.path, '__pycache__', 'a.pyc'), 'pyc\n')
    writeFileSync(path.join(worktree.path, '.DS_Store'), 'junk\n')
    writeFileSync(path.join(worktree.path, 'tracked.log'), 'edited tracked\n')

    const found = await ignoredCheckoutFiles(worktree.path, {
      reportedPaths: [
        path.join(worktree.path, 'reports', 'audit.md'),
        path.join(worktree.path, 'tracked.log'),
      ],
    })
    expect(found).toEqual(['.env.local', 'output/', 'reports/audit.md'])

    // Explicitly reported file inside a cache directory is still preserved.
    const reportedCache = await ignoredCheckoutFiles(worktree.path, {
      reportedPaths: ['__pycache__/a.pyc'],
    })
    expect(reportedCache).toContain('__pycache__/a.pyc')
  })

  it('counts no folder that an install makes again, unless told of a file in it', async () => {
    writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\ndist/\n.env\n')
    mkdirSync(path.join(repo, 'packages', 'web'), { recursive: true })
    writeFileSync(path.join(repo, 'packages', 'web', 'package.json'), '{}\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'ignore rules')
    const worktree = await createWorktree(repo, 'thread-s005-rebuilt1', root)
    const write = (...file: string[]) => {
      mkdirSync(path.join(worktree.path, ...file.slice(0, -1)), { recursive: true })
      writeFileSync(path.join(worktree.path, ...file), 'x\n')
    }
    write('node_modules', 'left-pad', 'index.js')
    write('packages', 'web', 'node_modules', 'left-pad', 'index.js')
    expect(await ignoredCheckoutFiles(worktree.path)).toEqual([])
    const patched = 'node_modules/left-pad/index.js'
    expect(await ignoredCheckoutFiles(worktree.path, { reportedPaths: [patched] })).toEqual([
      patched,
    ])
    // It may have been asked to build just that.
    write('dist', 'app.js')
    write('.env')
    expect(await ignoredCheckoutFiles(worktree.path)).toEqual(['.env', 'dist/'])
  })

  it('returns undefined when git cannot inspect the folder so callers keep it safely', async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), 'harness-notrepo-ign-'))
    try {
      expect(await ignoredCheckoutFiles(plain)).toBeUndefined()
    } finally {
      rmSync(plain, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('a checkout with a folder linked into it', () => {
  it('is removed without the folder the link points at', async () => {
    writeFileSync(path.join(repo, '.gitignore'), 'node_modules\ncache/\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'ignore rules')
    const real = path.join(repo, 'node_modules', 'left-pad', 'index.js')
    mkdirSync(path.dirname(real), { recursive: true })
    writeFileSync(real, 'x\n')
    const worktree = await createWorktree(repo, 'thread-linked-folder', root)
    const link = (at: string) => symlinkSync(path.join(repo, 'node_modules'), at, 'junction')
    link(path.join(worktree.path, 'node_modules'))
    mkdirSync(path.join(worktree.path, 'cache', 'deep'), { recursive: true })
    link(path.join(worktree.path, 'cache', 'deep', 'modules'))

    await removeWorktree(worktree)
    expect(existsSync(worktree.path)).toBe(false)
    expect(readFileSync(real, 'utf8')).toBe('x\n')
  })

  it('is removed without it when the link stands for a tracked folder', async () => {
    mkdirSync(path.join(repo, 'assets'))
    writeFileSync(path.join(repo, 'assets', 'logo.txt'), 'logo\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'assets')
    const worktree = await createWorktree(repo, 'thread-linked-assets', root)
    rmSync(path.join(worktree.path, 'assets'), { recursive: true })
    symlinkSync(path.join(repo, 'assets'), path.join(worktree.path, 'assets'), 'junction')

    await removeWorktree(worktree, true)
    expect(existsSync(worktree.path)).toBe(false)
    expect(readFileSync(path.join(repo, 'assets', 'logo.txt'), 'utf8')).toBe('logo\n')
  })
})

describe('hasUncommittedChanges', () => {
  it('is false for a fresh checkout and true once something is written', async () => {
    const worktree = await createWorktree(repo, 'thread-444444444444', root)
    expect(await hasUncommittedChanges(worktree.path)).toBe(false)

    writeFileSync(path.join(worktree.path, 'new.txt'), 'hello\n')
    expect(await hasUncommittedChanges(worktree.path)).toBe(true)
  })

  it('counts work inside a submodule', async () => {
    const { local } = addSubmodule()
    const worktree = await createWorktree(repo, 'thread-777777777777', root)
    git(worktree.path, ...local, 'submodule', 'update', '-q', '--init')
    expect(await hasUncommittedChanges(worktree.path)).toBe(false)
    writeFileSync(path.join(worktree.path, 'lib', 'part.txt'), 'changed by the agent\n')
    expect(await hasUncommittedChanges(worktree.path)).toBe(true)
  }, 120_000)

  it('reports nothing to lose for a checkout that is not there', async () => {
    // Not "unknown, so assume dirty": a directory that does not exist holds
    // no work, and warning about losing it would be a lie.
    const worktree = await createWorktree(repo, 'thread-666666666666', root)
    rmSync(worktree.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    expect(await hasUncommittedChanges(worktree.path)).toBe(false)
  })

  it('assumes work is at risk when git cannot answer', async () => {
    // A plain directory is not a repository, so status fails. Anything that
    // gates a destructive step must not read a failure as "clean".
    const plain = mkdtempSync(path.join(os.tmpdir(), 'harness-notrepo-'))
    try {
      expect(await hasUncommittedChanges(plain)).toBe(true)
      // Kept, but not called changed: nobody could look.
      expect(await checkoutState(plain)).toBe('unknown')
    } finally {
      rmSync(plain, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('carryUncommittedChanges', () => {
  // Bytes no line-ending conversion may touch: a NUL, a lone CR, CRLF, high bytes.
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00])
  const logo = Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff, 0x0d, 0x00, 0x0a, 0x80])
  /** Text as git checks it out here; autocrlf may have added CRs. */
  const text = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')

  beforeEach(() => {
    writeFileSync(path.join(repo, 'gone.txt'), 'delete me\n')
    writeFileSync(path.join(repo, 'image.bin'), image)
    writeFileSync(path.join(repo, '.gitignore'), '*.log\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'second')
  })

  it('carries nothing into another repository, even where it would fit', async () => {
    const other = mkdtempSync(path.join(os.tmpdir(), 'harness-other-repo-'))
    try {
      git(other, 'init', '-b', 'main')
      git(other, 'config', 'user.email', 'test@example.com')
      git(other, 'config', 'user.name', 'Test')
      writeFileSync(path.join(other, 'README.md'), 'other\n')
      git(other, 'add', '.')
      git(other, 'commit', '-m', 'first')
      const earlier = await createWorktree(repo, 'thread-earlier-0009', root)
      writeFileSync(path.join(earlier.path, 'new.txt'), 'new\n')
      const next = await createWorktree(other, 'thread-next-0009', root)

      expect(await carryUncommittedChanges(earlier.path, next)).toBeUndefined()

      expect(existsSync(path.join(next.path, 'new.txt'))).toBe(false)
    } finally {
      rmSync(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('copies modified, added, deleted, untracked and binary files into the new checkout', async () => {
    const earlier = await createWorktree(repo, 'thread-earlier-0001', root)
    writeFileSync(path.join(earlier.path, 'file.txt'), 'edited\n')
    writeFileSync(path.join(earlier.path, 'staged.txt'), 'staged before the limit\n')
    git(earlier.path, 'add', 'staged.txt')
    rmSync(path.join(earlier.path, 'gone.txt'))
    mkdirSync(path.join(earlier.path, 'notes'))
    writeFileSync(path.join(earlier.path, 'notes', 'todo.md'), 'not tracked yet\n')
    writeFileSync(path.join(earlier.path, 'Größe.txt'), 'non-ASCII name\n')
    writeFileSync(path.join(earlier.path, 'image.bin'), Buffer.concat([image, logo]))
    writeFileSync(path.join(earlier.path, 'logo.bin'), logo)
    writeFileSync(path.join(earlier.path, 'debug.log'), 'ignored\n')
    const earlierStatus = git(earlier.path, 'status', '--porcelain')

    const next = await createWorktree(repo, 'thread-next-0001', root, earlier.branch)
    expect(await carryUncommittedChanges(earlier.path, next)).toEqual({ carried: true })

    expect(text(path.join(next.path, 'file.txt'))).toBe('edited\n')
    expect(text(path.join(next.path, 'staged.txt'))).toBe('staged before the limit\n')
    expect(existsSync(path.join(next.path, 'gone.txt'))).toBe(false)
    expect(text(path.join(next.path, 'notes', 'todo.md'))).toBe('not tracked yet\n')
    expect(text(path.join(next.path, 'Größe.txt'))).toBe('non-ASCII name\n')
    expect(readFileSync(path.join(next.path, 'image.bin'))).toEqual(Buffer.concat([image, logo]))
    expect(readFileSync(path.join(next.path, 'logo.bin'))).toEqual(logo)
    // Ignored files are not the chat's work.
    expect(existsSync(path.join(next.path, 'debug.log'))).toBe(false)
    // Nothing committed or staged in the new checkout; the branch is where it was.
    expect(git(next.path, 'rev-parse', 'HEAD')).toBe(git(earlier.path, 'rev-parse', 'HEAD'))
    expect(git(next.path, 'diff', '--cached', '--name-only')).toBe('')
    // The earlier checkout is only read.
    expect(git(earlier.path, 'status', '--porcelain')).toBe(earlierStatus)
    expect(text(path.join(earlier.path, 'file.txt'))).toBe('edited\n')
  })

  it('leaves both checkouts as they were when the changes do not apply', async () => {
    const earlier = await createWorktree(repo, 'thread-earlier-0002', root)
    // The earlier chat committed on another branch, so its edits sit on a base
    // the new checkout does not have.
    git(earlier.path, 'switch', '-c', 'elsewhere')
    writeFileSync(path.join(earlier.path, 'file.txt'), 'committed elsewhere\n')
    git(earlier.path, 'commit', '-am', 'elsewhere')
    writeFileSync(path.join(earlier.path, 'file.txt'), 'edited elsewhere\n')
    writeFileSync(path.join(earlier.path, 'new.txt'), 'would apply on its own\n')
    const earlierStatus = git(earlier.path, 'status', '--porcelain')

    const next = await createWorktree(repo, 'thread-next-0002', root, earlier.branch)
    expect(await carryUncommittedChanges(earlier.path, next)).toMatchObject({ carried: false })

    expect(git(next.path, 'status', '--porcelain')).toBe('')
    expect(text(path.join(next.path, 'file.txt'))).toBe('original\n')
    expect(git(earlier.path, 'status', '--porcelain')).toBe(earlierStatus)
    expect(text(path.join(earlier.path, 'file.txt'))).toBe('edited elsewhere\n')
  })

  it('leaves changes larger than the limit where they are', async () => {
    const earlier = await createWorktree(repo, 'thread-earlier-0003', root)
    writeFileSync(path.join(earlier.path, 'large.txt'), 'x'.repeat(8_192))
    const next = await createWorktree(repo, 'thread-next-0003', root, earlier.branch)

    expect(await carryUncommittedChanges(earlier.path, next, 1_024)).toEqual({
      carried: false,
      reason: 'the changes are larger than 1024 bytes',
    })
    expect(git(next.path, 'status', '--porcelain')).toBe('')
    expect(existsSync(path.join(earlier.path, 'large.txt'))).toBe(true)
  })

  it('has nothing to carry from a clean checkout or one that is gone', async () => {
    const clean = await createWorktree(repo, 'thread-earlier-0004', root)
    const gone = await createWorktree(repo, 'thread-earlier-0005', root)
    writeFileSync(path.join(gone.path, 'file.txt'), 'lost with its folder\n')
    rmSync(gone.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    const next = await createWorktree(repo, 'thread-next-0004', root)

    expect(await carryUncommittedChanges(clean.path, next)).toBeUndefined()
    expect(await carryUncommittedChanges(gone.path, next)).toBeUndefined()
    expect(git(next.path, 'status', '--porcelain')).toBe('')
  })
})

describe('isRepository', () => {
  it('tells a repository from an ordinary folder', async () => {
    expect(await isRepository(repo)).toBe(true)
    const plain = mkdtempSync(path.join(os.tmpdir(), 'harness-plain-'))
    expect(await isRepository(plain)).toBe(false)
    rmSync(plain, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
})

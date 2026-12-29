import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import * as fsPromises from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  changedSince,
  changedSinceRestore,
  checkpointRepository,
  clearSnapshotRefs,
  filesRestored,
  NotARepositoryForCheckpoint,
  patchSince,
  retainCheckpoint,
  retainCheckpoints,
  restoreSnapshot,
  RestoreSnapshotError,
  takeSnapshot,
} from './checkpoint.js'
import { gitRepositoryTemplate, removeTestFolder } from './git-fixture.test-support.js'
import { DubiousOwnership } from './git-ownership.js'
import { runHistoryCli } from './history-cli.js'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

vi.mock('node:fs/promises', { spy: true })

/**
 * Against a real repository, because the thing that matters is whether the
 * user's files are actually where they were — not whether we can spell git's
 * arguments.
 */

let repo: string

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, windowsHide: true }).toString()

const read = (file: string) => readFileSync(path.join(repo, file), 'utf8')
const write = (file: string, text: string) => writeFileSync(path.join(repo, file), text)

// One committed repository with tracked.txt, copied for each test (git-fixture.test-support).
const template = gitRepositoryTemplate('harness-cp-', {
  'tracked.txt': 'original\n',
})

beforeEach(() => {
  repo = template.create()
})

afterEach(() => {
  removeTestFolder(repo)
})

// Built once, before the first test's own hooks, with its own budget for a slow runner.
beforeAll(() => {
  template.build()
}, 30_000)
afterAll(() => template.dispose())

describe('takeSnapshot', () => {
  it('reports a clean tree as having nothing to record', async () => {
    const snapshot = await takeSnapshot(repo)
    expect(snapshot.clean).toBe(true)
  })

  it('captures a modified file', async () => {
    write('tracked.txt', 'changed\n')
    const snapshot = await takeSnapshot(repo)
    expect(snapshot.clean).toBe(false)
  })

  it('captures files git is not tracking yet', async () => {
    write('brand-new.txt', 'written by the agent\n')
    const snapshot = await takeSnapshot(repo)

    // An agent's first act is often creating a file. A snapshot that skipped
    // untracked files would not be able to remove it on rollback.
    expect(snapshot.clean).toBe(false)
    const listed = execFileSync('git', ['ls-tree', '-r', '--name-only', snapshot.commit], {
      cwd: repo,
      windowsHide: true,
    }).toString()
    expect(listed).toContain('brand-new.txt')
  })

  it('leaves the user staging area exactly as it was', async () => {
    write('tracked.txt', 'changed\n')
    write('staged.txt', 'deliberately staged\n')
    git('add', 'staged.txt')
    const before = git('status', '--porcelain')

    await takeSnapshot(repo)

    // Staging the user's work as a side effect of taking a backup would leave
    // them with a rearranged index they did not touch.
    expect(git('status', '--porcelain')).toBe(before)
  })

  it('does not put the snapshot on a branch or in the log', async () => {
    write('tracked.txt', 'changed\n')
    await takeSnapshot(repo)

    expect(git('log', '--oneline').trim().split('\n')).toHaveLength(1)
    expect(git('status', '--porcelain')).toContain('tracked.txt')
  })

  it('refuses a folder that is not a repository', async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), 'harness-plain-'))
    await expect(takeSnapshot(plain)).rejects.toBeInstanceOf(NotARepositoryForCheckpoint)
    rmSync(plain, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    })
  })

  it('says git refuses a repository another user owns, not that there is none', async () => {
    // Git's own test switch refuses the repository as if another account owned
    // it, and an empty global config keeps this machine's safe.directory out.
    const configDir = mkdtempSync(path.join(os.tmpdir(), 'harness-cp-config-'))
    const config = path.join(configDir, 'empty.gitconfig')
    writeFileSync(config, '')
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    vi.stubEnv('GIT_CONFIG_GLOBAL', config)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    try {
      const refused = await takeSnapshot(repo).catch((error: unknown) => error)
      expect(refused).toBeInstanceOf(DubiousOwnership)
      expect((refused as DubiousOwnership).message).toContain(repo)
    } finally {
      vi.unstubAllEnvs()
      rmSync(configDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      })
    }
  })

  it('keeps a snapshot reachable during Git garbage collection', async () => {
    write('tracked.txt', 'saved before cleanup\n')
    const snapshot = await takeSnapshot(repo)
    git('gc', '--prune=now')
    expect(git('show', `${snapshot.commit}:tracked.txt`)).toBe('saved before cleanup\n')
    expect((await takeSnapshot(repo)).commit).toBe(snapshot.commit)
  })

  it('snapshots and restores a repository before its first commit', async () => {
    const fresh = mkdtempSync(path.join(os.tmpdir(), 'harness-cp-unborn-'))
    try {
      execFileSync('git', ['init', '-b', 'main', fresh], { windowsHide: true })
      execFileSync('git', ['-C', fresh, 'config', 'core.autocrlf', 'false'], {
        windowsHide: true,
      })
      expect((await takeSnapshot(fresh)).clean).toBe(true)
      writeFileSync(path.join(fresh, 'first.txt'), 'before the agent\n')
      const snapshot = await takeSnapshot(fresh)
      expect(snapshot.clean).toBe(false)
      writeFileSync(path.join(fresh, 'first.txt'), 'agent edit\n')
      writeFileSync(path.join(fresh, 'agent.txt'), 'new\n')

      await restoreSnapshot(fresh, snapshot.commit)

      expect(readFileSync(path.join(fresh, 'first.txt'), 'utf8')).toBe('before the agent\n')
      expect(existsSync(path.join(fresh, 'agent.txt'))).toBe(false)
      expect(() =>
        execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
          cwd: fresh,
          stdio: 'ignore',
        }),
      ).toThrow()
    } finally {
      rmSync(fresh, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      })
    }
  })

  it('records a snapshot without a configured Git identity', async () => {
    git('config', 'user.useConfigOnly', 'true')
    git('config', '--unset', 'user.email')
    git('config', '--unset', 'user.name')
    write('tracked.txt', 'changed\n')
    const snapshot = await takeSnapshot(repo)
    expect(git('log', '-1', '--format=%an <%ae>', snapshot.commit).trim()).toBe(
      'TasteCode checkpoint <checkpoint@tastecode.invalid>',
    )
  })
})

describe('patchSince', () => {
  it('gives Undo a patch git can apply back, whatever the diff settings', async () => {
    // A user's own setting; a textconv driver would change the contents the same way.
    git('config', 'diff.noprefix', 'true')
    const before = await takeSnapshot(repo)
    write('tracked.txt', 'changed\n')
    writeFileSync(path.join(repo, 'image.bin'), Buffer.from([0, 1, 2, 255, 254, 0, 9, 10, 0, 7]))

    const patch = await patchSince(repo, before.commit, ['tracked.txt', 'image.bin'])

    expect(patch).toContain('diff --git a/tracked.txt b/tracked.txt')
    expect(patch).toContain('GIT binary patch')
    // What Undo does with it: reverse the edit block's changes.
    execFileSync('git', ['apply', '-R', '--check', '-'], {
      cwd: repo,
      input: patch,
      windowsHide: true,
    })
  })
})

describe('patchSince in a project inside a repository', () => {
  it('names files by absolute path, so Undo knows they are in the project', async () => {
    mkdirSync(path.join(repo, 'pkg'))
    const project = path.join(repo, 'pkg')
    writeFileSync(path.join(project, 'app.txt'), 'before\n')
    const before = await takeSnapshot(project)
    writeFileSync(path.join(project, 'app.txt'), 'after\n')

    const patch = await patchSince(project, before.commit, ['app.txt'])

    const absolute = realpathSync(project).split(path.sep).join('/')
    expect(patch).toContain(`--- a/${absolute}/app.txt`)
    expect(patch).toContain(`+++ b/${absolute}/app.txt`)
  })
})

describe('takeSnapshot from the checkout index', () => {
  /** Older than any index written here, so no entry is racily clean by accident. */
  const settled = new Date('2020-01-01T00:00:00Z')
  const show = (commit: string, file: string) => git('show', `${commit}:${file}`)

  it
    .skipIf(process.platform === 'win32' || process.getuid?.() === 0)
    .each(['checkout', 'linked worktree'])(
    'does not read a tracked file whose recorded stat is unchanged in a %s',
    async (kind) => {
      const linked = kind === 'linked worktree'
      const checkout = linked ? mkdtempSync(path.join(os.tmpdir(), 'harness-cp-linked-')) : repo
      if (linked) git('worktree', 'add', '--detach', checkout, 'HEAD')
      const inCheckout = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: checkout,
          windowsHide: true,
        }).toString()
      const tracked = path.join(checkout, 'tracked.txt')
      // Revoking read access changes ctime, which git would otherwise compare.
      git('config', 'core.trustctime', 'false')
      utimesSync(tracked, settled, settled)
      inCheckout('update-index', '--refresh')
      chmodSync(tracked, 0o000)
      writeFileSync(path.join(checkout, 'agent.txt'), 'agent edit\n')
      try {
        // Hashing every tracked file would have to open this one and fail.
        const snapshot = await takeSnapshot(checkout)
        expect(show(snapshot.commit, 'tracked.txt')).toBe('original\n')
        expect(show(snapshot.commit, 'agent.txt')).toBe('agent edit\n')
      } finally {
        chmodSync(tracked, 0o644)
        if (linked) {
          git('worktree', 'remove', '--force', checkout)
          rmSync(checkout, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 100,
          })
        }
      }
    },
  )

  it('re-reads a same-size edit written in the tick its index was', async () => {
    // Only the racy-entry check can see this edit: size, mtime and inode all match.
    git('config', 'core.trustctime', 'false')
    const tracked = path.join(repo, 'tracked.txt')
    utimesSync(tracked, settled, settled)
    git('update-index', '--refresh')
    utimesSync(path.join(repo, '.git', 'index'), settled, settled)
    write('tracked.txt', 'changed!\n')
    utimesSync(tracked, settled, settled)

    const snapshot = await takeSnapshot(repo)

    expect(show(snapshot.commit, 'tracked.txt')).toBe('changed!\n')
  })

  it.each(['--assume-unchanged', '--skip-worktree'])(
    'records working edits to a file marked %s and keeps the mark',
    async (mark) => {
      git('update-index', mark, 'tracked.txt')
      const marks = git('ls-files', '-v')
      write('tracked.txt', 'kept out of git status\n')

      const snapshot = await takeSnapshot(repo)

      // Trusting the mark would record HEAD here, and a restore would overwrite the edit.
      expect(show(snapshot.commit, 'tracked.txt')).toBe('kept out of git status\n')
      expect(git('ls-files', '-v')).toBe(marks)
    },
  )

  it('records the working copy of a file staged and then edited again', async () => {
    write('tracked.txt', 'staged\n')
    git('add', 'tracked.txt')
    write('tracked.txt', 'edited after staging\n')

    const snapshot = await takeSnapshot(repo)

    expect(show(snapshot.commit, 'tracked.txt')).toBe('edited after staging\n')
    expect(git('diff', '--cached', '--name-only')).toBe('tracked.txt\n')
  })

  it('records conflict markers while the merge is still unresolved', async () => {
    git('checkout', '-q', '-b', 'side')
    write('tracked.txt', 'side\n')
    git('commit', '-q', '-am', 'side')
    git('checkout', '-q', 'main')
    write('tracked.txt', 'main\n')
    git('commit', '-q', '-am', 'main')
    expect(() =>
      execFileSync('git', ['merge', 'side'], {
        cwd: repo,
        stdio: 'ignore',
        windowsHide: true,
      }),
    ).toThrow()
    const conflicted = read('tracked.txt')

    const snapshot = await takeSnapshot(repo)

    expect(show(snapshot.commit, 'tracked.txt')).toBe(conflicted)
    expect(git('ls-files', '--unmerged')).not.toBe('')
  })
})

describe('takeSnapshot of a checkout that matches HEAD', () => {
  /** The git commands an action runs, from git's own trace; every run inherits this environment. */
  async function gitCommands<T>(
    action: () => Promise<T>,
  ): Promise<{ result: T; commands: string[] }> {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'harness-cp-trace-'))
    const trace = path.join(traceDir, 'trace.json')
    vi.stubEnv('GIT_TRACE2_EVENT', trace)
    try {
      const result = await action()
      const commands = existsSync(trace)
        ? readFileSync(trace, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(
              (line) =>
                JSON.parse(line) as {
                  event: string
                  sid: string
                  name?: string
                },
            )
            // Top-level runs only; a git that starts another git nests its session id.
            .filter((event) => event.event === 'cmd_name' && !event.sid.includes('/'))
            .map((event) => event.name ?? '')
        : []
      return { result, commands }
    } finally {
      vi.unstubAllEnvs()
      rmSync(traceDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      })
    }
  }
  /**
   * The tree a full snapshot records, built here independently: HEAD in a
   * private index, every working change, and the ignored files the user's own
   * index tracks.
   */
  function fullSnapshotTree(): string {
    const indexDir = mkdtempSync(path.join(os.tmpdir(), 'harness-cp-index-'))
    try {
      const env = {
        ...process.env,
        GIT_INDEX_FILE: path.join(indexDir, 'index'),
      }
      const run = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, env, windowsHide: true }).toString().trim()
      const trackedIgnored = git('ls-files', '--cached', '--ignored', '--exclude-standard', '-z')
        .split('\0')
        .filter(Boolean)
      run('read-tree', 'HEAD')
      run('add', '-A')
      if (trackedIgnored.length) run('add', '-f', '--', ...trackedIgnored)
      return run('write-tree')
    } finally {
      rmSync(indexDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      })
    }
  }
  const treeOf = (commit: string) => git('rev-parse', `${commit}^{tree}`).trim()
  const FULL_PATH = ['add', 'write-tree']

  it('records HEAD with a status instead of rebuilding the tree', async () => {
    const { result: snapshot, commands } = await gitCommands(() => takeSnapshot(repo))

    expect(snapshot).toEqual({
      commit: git('rev-parse', 'HEAD').trim(),
      clean: true,
    })
    expect(treeOf(snapshot.commit)).toBe(fullSnapshotTree())
    expect(commands).toContain('status')
    expect(commands).not.toEqual(expect.arrayContaining(FULL_PATH))
    // HEAD, the status, the index mark check and the protecting ref.
    expect(commands).toHaveLength(4)
  })

  it('only confirms it while the index says the same', async () => {
    const take = () => gitCommands(() => takeSnapshot(repo, { retainIn: 'turns' }))
    const { result: first } = await take()
    expect(first.clean).toBe(true)

    const again = await take()
    expect(again.commands.sort()).toEqual(['rev-parse', 'status'])
    expect(again.result).toEqual(first)

    // An edit the status does not name, as the index was told to leave it out.
    git('update-index', '--assume-unchanged', 'tracked.txt')
    write('tracked.txt', 'kept out of git status\n')
    const { result: marked } = await take()
    expect(git('show', `${marked.commit}:tracked.txt`)).toBe('kept out of git status\n')
  })

  describe('that has changes', () => {
    /** HEAD and the status, the index steps, the tree, the commit and its ref. */
    const WHOLE = 8
    const take = () => gitCommands(() => takeSnapshot(repo, { retainIn: 'turns' }))

    it('takes few git runs, and only confirms the last one while nothing changed', async () => {
      write('tracked.txt', 'changed\n')
      write('new.txt', 'new\n')
      const first = await take()
      expect(first.commands).toHaveLength(WHOLE)
      expect(treeOf(first.result.commit)).toBe(fullSnapshotTree())

      const again = await take()
      // The refs that keep it are there already: nothing is written.
      expect(again.commands.sort()).toEqual(['rev-parse', 'status'])
      expect(again.result).toEqual(first.result)
    })

    it('keeps the last one for a namespace that has none of it yet, or lost it', async () => {
      write('tracked.txt', 'changed\n')
      const { result: first } = await gitCommands(() => takeSnapshot(repo))
      const ref = `refs/harness/checkpoints/turns/${first.commit}`
      expect(git('for-each-ref', ref)).toBe('')

      expect((await take()).commands.sort()).toEqual(['rev-parse', 'status', 'update-ref'])
      expect(git('rev-parse', ref).trim()).toBe(first.commit)

      // In a pack, where git reads it but no file of its own says so.
      git('pack-refs', '--all')
      expect((await take()).commands).toContain('update-ref')
      expect(git('rev-parse', ref).trim()).toBe(first.commit)
    })

    it('builds one for two that ask at once', async () => {
      write('tracked.txt', 'changed\n')
      write('new.txt', 'new\n')
      const { result, commands } = await gitCommands(() =>
        Promise.all([
          takeSnapshot(repo, { retainIn: 'turns' }),
          takeSnapshot(repo, { retainIn: 'turns' }),
        ]),
      )
      expect(result[1]).toEqual(result[0])
      expect(treeOf(result[0].commit)).toBe(fullSnapshotTree())
      expect(commands.filter((command) => command === 'write-tree')).toHaveLength(1)
    })

    it.each([
      ['a changed file written again', () => write('tracked.txt', 'differs\n')],
      ['an untracked file written again', () => write('new.txt', 'NEW\n')],
      [
        'a same-size edit that kept the time of the file',
        () => {
          const { atime, mtime } = statSync(path.join(repo, 'new.txt'))
          write('new.txt', 'NEW\n')
          utimesSync(path.join(repo, 'new.txt'), atime, mtime)
        },
      ],
      ['another file', () => write('more.txt', 'more\n')],
      ['a file gone', () => rmSync(path.join(repo, 'new.txt'))],
      ['a change committed', () => void git('commit', '-q', '-am', 'second')],
      [
        'an edit hidden from status by a mark',
        () => {
          git('update-index', '--assume-unchanged', 'steady.txt')
          write('steady.txt', 'kept out of git status\n')
        },
      ],
      [
        'a force-added ignored file written again',
        () => {
          git('add', '-f', 'local.txt')
          write('local.txt', 'written again\n')
        },
      ],
    ])('takes a whole one again after %s', async (_, change) => {
      write('steady.txt', 'steady\n')
      write('.gitignore', 'local.txt\n')
      git('add', '.')
      git('commit', '-q', '-m', 'more files')
      write('tracked.txt', 'changed\n')
      write('new.txt', 'new\n')
      write('local.txt', 'ignored\n')
      await take()
      change()

      const { result: snapshot, commands } = await take()

      expect(commands).toEqual(expect.arrayContaining(FULL_PATH))
      // The marked file is recorded as it is on the disk, which git would leave out here.
      git('update-index', '--no-assume-unchanged', 'steady.txt')
      expect(treeOf(snapshot.commit)).toBe(fullSnapshotTree())
    })

    it('takes a whole one again when a file changed under the last one, and was put back', async () => {
      write('tracked.txt', 'changed\n')
      write('steady.txt', 'steady\n')
      git('add', 'steady.txt')
      git('commit', '-q', '-m', 'more files')
      // After git listed what changed, before the files are read.
      const mkdtemp = vi.mocked(fsPromises.mkdtemp)
      mkdtemp.mockImplementationOnce(async (prefix) => {
        write('steady.txt', 'for a moment\n')
        return mkdtempSync(prefix as string)
      })
      const first = await take()
      expect(git('show', `${first.result.commit}:steady.txt`)).toBe('for a moment\n')
      write('steady.txt', 'steady\n')

      const { result: snapshot } = await take()
      expect(git('show', `${snapshot.commit}:steady.txt`)).toBe('steady\n')
    })

    it('takes a whole one again when the repository lost the last one', async () => {
      write('tracked.txt', 'changed\n')
      const { result: lost } = await take()
      for (const ref of ['snapshots', 'checkpoints/turns'])
        git('update-ref', '-d', `refs/harness/${ref}/${lost.commit}`)
      const { commit } = lost
      rmSync(path.join(repo, '.git', 'objects', commit.slice(0, 2), commit.slice(2)), {
        force: true,
      })
      const { result: snapshot } = await take()
      expect(git('show', `${snapshot.commit}:tracked.txt`)).toBe('changed\n')
    })
  })

  it('records HEAD beside ignored files, which no snapshot holds', async () => {
    write('.gitignore', 'build/\n*.log\n')
    git('add', '.gitignore')
    git('commit', '-m', 'ignore build output')
    mkdirSync(path.join(repo, 'build'))
    write(path.join('build', 'out.js'), 'generated\n')
    write('debug.log', 'noise\n')

    const { result: snapshot, commands } = await gitCommands(() => takeSnapshot(repo))

    expect(snapshot.commit).toBe(git('rev-parse', 'HEAD').trim())
    expect(treeOf(snapshot.commit)).toBe(fullSnapshotTree())
    expect(commands).not.toEqual(expect.arrayContaining(FULL_PATH))
  })

  it.each([
    ['a modified file', () => write('tracked.txt', 'changed\n')],
    ['an untracked file', () => write('new.txt', 'new\n')],
    ['a deleted file', () => rmSync(path.join(repo, 'tracked.txt'))],
    [
      'a staged change undone in the working copy',
      () => {
        write('tracked.txt', 'staged\n')
        git('add', 'tracked.txt')
        write('tracked.txt', 'original\n')
      },
    ],
    [
      'a force-added ignored file',
      () => {
        write('.gitignore', 'local.txt\n')
        git('add', '.gitignore')
        git('commit', '-m', 'ignore local file')
        write('local.txt', 'kept on purpose\n')
        git('add', '-f', 'local.txt')
      },
    ],
    [
      'modified, untracked, ignored and deleted files together',
      () => {
        write('gone.txt', 'committed\n')
        write('.gitignore', '*.log\n')
        git('add', '.')
        git('commit', '-m', 'second')
        write('tracked.txt', 'changed\n')
        write('new.txt', 'new\n')
        write('debug.log', 'ignored\n')
        rmSync(path.join(repo, 'gone.txt'))
      },
    ],
  ])('takes the full snapshot of a checkout with %s', async (_, change) => {
    change()

    const { result: snapshot, commands } = await gitCommands(() => takeSnapshot(repo))

    expect(commands).toEqual(expect.arrayContaining(FULL_PATH))
    expect(treeOf(snapshot.commit)).toBe(fullSnapshotTree())
    expect(git('ls-tree', '-r', '--name-only', snapshot.commit)).not.toContain('debug.log')
  })

  it('takes the full snapshot when the index hides an edit from status', async () => {
    git('update-index', '--assume-unchanged', 'tracked.txt')
    write('tracked.txt', 'kept out of git status\n')
    expect(git('status', '--porcelain')).toBe('')

    const { result: snapshot, commands } = await gitCommands(() => takeSnapshot(repo))

    expect(commands).toEqual(expect.arrayContaining(FULL_PATH))
    expect(git('show', `${snapshot.commit}:tracked.txt`)).toBe('kept out of git status\n')
  })

  it.each([
    ['a clean checkout', () => undefined, 4],
    ['a changed checkout', () => write('tracked.txt', 'changed\n'), undefined],
  ])(
    'keeps the checkpoint of %s with the run that protects its snapshot',
    async (_, change, runs) => {
      change()

      const { result: snapshot, commands } = await gitCommands(() =>
        takeSnapshot(repo, { retainIn: 'turns' }),
      )

      expect(commands.filter((command) => command === 'update-ref')).toHaveLength(1)
      if (runs !== undefined) expect(commands).toHaveLength(runs)
      expect(git('for-each-ref', '--format=%(refname)', 'refs/harness/').split('\n')).toEqual(
        expect.arrayContaining([
          `refs/harness/checkpoints/turns/${snapshot.commit}`,
          `refs/harness/snapshots/${snapshot.commit}`,
        ]),
      )
    },
  )

  it('refuses a checkpoint namespace that is not a plain name', async () => {
    await expect(takeSnapshot(repo, { retainIn: '../heads/main' })).rejects.toThrow(
      'invalid checkpoint namespace',
    )
    expect(git('for-each-ref', 'refs/harness/')).toBe('')
  })

  it('restores from a checkpoint taken on a clean checkout', async () => {
    write('gone.txt', 'committed\n')
    git('add', '.')
    git('commit', '-m', 'second')
    const { result: before, commands } = await gitCommands(() => takeSnapshot(repo))
    expect(commands).not.toEqual(expect.arrayContaining(FULL_PATH))
    write('tracked.txt', 'agent edit\n')
    write('agent.txt', 'agent file\n')
    rmSync(path.join(repo, 'gone.txt'))

    await restoreSnapshot(repo, before.commit)

    expect(read('tracked.txt')).toBe('original\n')
    expect(read('gone.txt')).toBe('committed\n')
    expect(existsSync(path.join(repo, 'agent.txt'))).toBe(false)
    expect(git('status', '--porcelain')).toBe('')
  })
})

describe('changedSinceRestore', () => {
  it('counts only what taking the restore back would write over', async () => {
    write('same.txt', 'untouched\n')
    const before = await takeSnapshot(repo)
    write('tracked.txt', 'the agent changed this\n')
    write('made.txt', 'the agent made this\n')
    const replaced = await restoreSnapshot(repo, before.commit)
    const files = await filesRestored(repo, before.commit, replaced.commit)
    expect(files).toEqual(['made.txt', 'tracked.txt'])
    const edited = () => changedSinceRestore(repo, before.commit, replaced.commit, files)
    expect(await edited()).toEqual([])

    // Files the restore did not write, and one that already is what the undo brings back.
    write('same.txt', 'edited since\n')
    write('other.txt', 'made since\n')
    write('made.txt', 'the agent made this\n')
    expect(await edited()).toEqual([])

    write('tracked.txt', 'edited since\n')
    expect(await edited()).toEqual(['tracked.txt'])
    await restoreSnapshot(repo, replaced.commit, undefined, ['made.txt'])
    expect(read('tracked.txt')).toBe('edited since\n')
    expect(read('same.txt')).toBe('edited since\n')
    expect(read('other.txt')).toBe('made since\n')
  })
})

describe('restoreSnapshot', () => {
  it('puts back only the files it is given, and the others stay', async () => {
    write('deleted.txt', 'committed\n')
    git('add', '.')
    git('commit', '-m', 'second')
    const before = await takeSnapshot(repo)
    write('tracked.txt', 'chat edit\n')
    write('made.txt', 'chat file\n')
    rmSync(path.join(repo, 'deleted.txt'))
    write('foreign.txt', 'someone else\n')
    write('.gitignore', 'ignored-by-someone\n')

    const replaced = await restoreSnapshot(repo, before.commit, undefined, [
      'tracked.txt',
      'made.txt',
      'deleted.txt',
      'unchanged.txt',
    ])
    expect(replaced.files?.sort()).toEqual(['deleted.txt', 'made.txt', 'tracked.txt'])
    expect(read('tracked.txt')).toBe('original\n')
    expect(existsSync(path.join(repo, 'made.txt'))).toBe(false)
    expect(read('deleted.txt')).toBe('committed\n')
    expect(read('foreign.txt')).toBe('someone else\n')
    expect(read('.gitignore')).toBe('ignored-by-someone\n')

    write('foreign.txt', 'someone else again\n')
    const undone = await restoreSnapshot(repo, replaced.commit, undefined, replaced.files)
    expect(undone.files?.sort()).toEqual(['deleted.txt', 'made.txt', 'tracked.txt'])
    expect(read('tracked.txt')).toBe('chat edit\n')
    expect(read('made.txt')).toBe('chat file\n')
    expect(existsSync(path.join(repo, 'deleted.txt'))).toBe(false)
    expect(read('foreign.txt')).toBe('someone else again\n')
  })

  it('leaves a commit made since alone and puts back only the given files of it', async () => {
    const before = await takeSnapshot(repo)
    write('tracked.txt', 'chat edit\n')
    write('foreign.txt', 'someone else\n')
    git('add', '.')
    git('commit', '-m', 'after the checkpoint')
    const head = git('rev-parse', 'HEAD')

    await restoreSnapshot(repo, before.commit, undefined, ['tracked.txt'])
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(read('tracked.txt')).toBe('original\n')
    expect(read('foreign.txt')).toBe('someone else\n')
    expect(git('status', '--porcelain')).toBe(' M tracked.txt\n')
  })

  it('touches no file when none of the given ones changed', async () => {
    const before = await takeSnapshot(repo)
    write('foreign.txt', 'someone else\n')
    const replaced = await restoreSnapshot(repo, before.commit, undefined, ['tracked.txt'])
    expect(replaced.files).toEqual([])
    expect(read('foreign.txt')).toBe('someone else\n')
    expect(read('tracked.txt')).toBe('original\n')
  })

  it('preserves leading whitespace in Git paths and leaves ignored lookalikes alone', async () => {
    write('.gitignore', 'victim.txt\n')
    git('add', '.gitignore')
    git('commit', '-m', 'ignore private file')
    const before = await takeSnapshot(repo)
    write(' victim.txt', 'agent file\n')
    write('victim.txt', 'private ignored file\n')
    expect(await changedSince(repo, before.commit)).toEqual([' victim.txt'])
    const replaced = await restoreSnapshot(repo, before.commit)
    expect(existsSync(path.join(repo, ' victim.txt'))).toBe(false)
    expect(read('victim.txt')).toBe('private ignored file\n')
    await restoreSnapshot(repo, replaced.commit)
    expect(read(' victim.txt')).toBe('agent file\n')
  })

  it('backs up a file that became ignored after the checkpoint before overwriting it', async () => {
    write('.env', 'checkpoint secret\n')
    const before = await takeSnapshot(repo)
    write('.gitignore', '.env\n')
    write('.env', 'newer secret\n')

    const replaced = await restoreSnapshot(repo, before.commit)
    expect(read('.env')).toBe('checkpoint secret\n')
    expect(existsSync(path.join(repo, '.gitignore'))).toBe(false)
    expect(git('show', `${replaced.commit}:.env`)).toBe('newer secret\n')

    await restoreSnapshot(repo, replaced.commit)
    expect(read('.env')).toBe('newer secret\n')
    expect(read('.gitignore')).toBe('.env\n')
  })

  it('backs up an ignored file standing where the checkpoint has a folder', async () => {
    mkdirSync(path.join(repo, 'config'))
    write('config/tracked', 'checkpoint\n')
    git('add', 'config/tracked')
    git('commit', '-m', 'config folder')
    const before = await takeSnapshot(repo)
    git('rm', '-q', 'config/tracked')
    write('.gitignore', 'config\n')
    write('config', 'unsaved settings\n')

    const replaced = await restoreSnapshot(repo, before.commit)
    expect(read('config/tracked')).toBe('checkpoint\n')
    expect(git('show', `${replaced.commit}:config`)).toBe('unsaved settings\n')

    await restoreSnapshot(repo, replaced.commit)
    expect(read('config')).toBe('unsaved settings\n')
  })

  it('restores a project folder to the moment before its first file', async () => {
    mkdirSync(path.join(repo, 'empty-project'))
    const project = path.join(repo, 'empty-project')
    const before = await takeSnapshot(project)
    writeFileSync(path.join(project, 'first.js'), 'agent change\n')

    await restoreSnapshot(project, before.commit)
    expect(existsSync(path.join(project, 'first.js'))).toBe(false)
    expect(read('tracked.txt')).toBe('original\n')
  })

  // Windows file names cannot hold a colon.
  it.skipIf(process.platform === 'win32')(
    'restores a project folder whose name starts with a colon',
    async () => {
      const project = path.join(repo, ':work')
      mkdirSync(project)
      writeFileSync(path.join(project, 'file.txt'), 'original\n')
      git('add', '.')
      git('commit', '-m', 'colon folder')
      const before = await takeSnapshot(project)
      writeFileSync(path.join(project, 'file.txt'), 'agent change\n')

      await restoreSnapshot(project, before.commit)
      expect(readFileSync(path.join(project, 'file.txt'), 'utf8')).toBe('original\n')
    },
  )

  it('restores a file marked skip-worktree and leaves the mark in place', async () => {
    const before = await takeSnapshot(repo)
    git('update-index', '--skip-worktree', 'tracked.txt')
    write('tracked.txt', 'agent change\n')

    const replaced = await restoreSnapshot(repo, before.commit)
    expect(read('tracked.txt')).toBe('original\n')
    expect(git('ls-files', '-v', 'tracked.txt')).toMatch(/^S /)
    expect(git('show', `${replaced.commit}:tracked.txt`)).toBe('agent change\n')
  })

  it('leaves the folders a sparse checkout excludes off the disk', async () => {
    mkdirSync(path.join(repo, 'keep'))
    mkdirSync(path.join(repo, 'dir'))
    write('keep/kept.txt', 'kept\n')
    write('dir/excluded.txt', 'excluded\n')
    git('add', '.')
    git('commit', '-m', 'two folders')
    git('sparse-checkout', 'set', '--cone', 'keep')
    expect(existsSync(path.join(repo, 'dir'))).toBe(false)
    const before = await takeSnapshot(repo)
    write('keep/kept.txt', 'agent change\n')

    await restoreSnapshot(repo, before.commit)
    expect(read('keep/kept.txt')).toBe('kept\n')
    expect(existsSync(path.join(repo, 'dir'))).toBe(false)
  })

  it('still restores when a checkpointed folder became a link to another folder', async (context) => {
    mkdirSync(path.join(repo, 'assets'))
    write('assets/logo.txt', 'checkpoint\n')
    write('notes.txt', 'checkpoint\n')
    const before = await takeSnapshot(repo)
    renameSync(path.join(repo, 'assets'), path.join(repo, 'shared'))
    try {
      symlinkSync('shared', path.join(repo, 'assets'), 'dir')
    } catch {
      // Windows without Developer Mode or admin rights cannot create one.
      context.skip()
    }
    write('notes.txt', 'agent\n')

    await restoreSnapshot(repo, before.commit)

    expect(read('notes.txt')).toBe('checkpoint\n')
  })

  describe.skipIf(!canCreateSymlinks())('when a folder of the checkpoint became a link', () => {
    it('looks nothing up behind one to another computer', async () => {
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      mkdirSync(path.join(repo, 'sub', 'deep'), { recursive: true })
      const behind = ['sub/f.txt', 'sub/deep/g.txt']
      for (const file of behind) write(file, 'checkpoint\n')
      git('add', '.')
      git('commit', '-q', '-m', 'folders')
      const before = await takeSnapshot(repo)
      rmSync(path.join(repo, 'sub'), { recursive: true })
      symlinkSync(share, path.join(repo, 'sub'), 'dir')
      write('tracked.txt', 'agent\n')
      const lstat = vi.mocked(fsPromises.lstat)
      lstat.mockClear()

      expect((await changedSince(repo, before.commit)).sort()).toEqual([
        'sub',
        ...behind.toSorted(),
        'tracked.txt',
      ])
      expect(await patchSince(repo, before.commit, behind)).toContain('deleted file')
      const again = await takeSnapshot(repo)
      expect(git('ls-tree', again.commit, 'sub')).toMatch(/^120000 /)
      await restoreSnapshot(repo, before.commit)

      const through = path.join(realpathSync(repo), 'sub') + path.sep
      expect(lstat.mock.calls.filter(([file]) => String(file).startsWith(through))).toEqual([])
      for (const file of behind) expect(read(file)).toBe('checkpoint\n')
      expect(read('tracked.txt')).toBe('original\n')
    })

    it('deletes no file behind it when the restore fails and is taken back', async () => {
      const outside = path.join(repo, '..', `${path.basename(repo)}-outside`)
      mkdirSync(outside)
      try {
        writeFileSync(path.join(outside, 'f.txt'), 'the user’s own\n')
        mkdirSync(path.join(repo, 'sub'))
        write('sub/f.txt', 'checkpoint\n')
        const before = await takeSnapshot(repo)
        rmSync(path.join(repo, 'sub'), { recursive: true })
        symlinkSync(outside, path.join(repo, 'sub'), 'dir')
        write('added.txt', 'agent\n')
        const { rm } = await vi.importActual<typeof fsPromises>('node:fs/promises')
        const removal = vi.spyOn(fsPromises, 'rm').mockImplementation(async (target, options) => {
          if (path.basename(String(target)) === 'added.txt') throw new Error('file is locked')
          return rm(target, options)
        })
        try {
          await expect(restoreSnapshot(repo, before.commit)).rejects.toThrow('file is locked')
        } finally {
          removal.mockRestore()
        }
        expect(readFileSync(path.join(outside, 'f.txt'), 'utf8')).toBe('the user’s own\n')
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    })
  })

  it('backs up working edits to force-staged ignored files without changing their index', async () => {
    write('.gitignore', 'local.txt\n')
    git('add', '.gitignore')
    git('commit', '-m', 'ignore local file')
    const before = await takeSnapshot(repo)
    write('local.txt', 'staged\n')
    git('add', '-f', 'local.txt')
    write('local.txt', 'unstaged latest work\n')
    const index = git('diff', '--cached', '--binary')
    const replaced = await restoreSnapshot(repo, before.commit)
    expect(existsSync(path.join(repo, 'local.txt'))).toBe(false)
    expect(git('show', `${replaced.commit}:local.txt`)).toBe('unstaged latest work\n')
    await restoreSnapshot(repo, replaced.commit)
    expect(read('local.txt')).toBe('unstaged latest work\n')
    expect(git('diff', '--cached', '--binary')).toBe(index)
  })

  it('rolls back earlier deletions when a later restore operation fails', async () => {
    const before = await takeSnapshot(repo)
    write('added-a.txt', 'first\n')
    write('added-b.txt', 'second\n')
    const { rm: originalRm } = await vi.importActual<typeof fsPromises>('node:fs/promises')
    const removal = vi.spyOn(fsPromises, 'rm').mockImplementation(async (target, options) => {
      if (path.basename(String(target)) === 'added-b.txt') throw new Error('file is locked')
      return originalRm(target, options)
    })
    try {
      await expect(restoreSnapshot(repo, before.commit)).rejects.toThrow('file is locked')
      expect(read('added-a.txt')).toBe('first\n')
      expect(read('added-b.txt')).toBe('second\n')
      expect(read('tracked.txt')).toBe('original\n')
    } finally {
      removal.mockRestore()
    }
  })

  it('exposes the protected backup when both restore and rollback fail', async () => {
    write('target-only.txt', 'checkpoint\n')
    const before = await takeSnapshot(repo)
    rmSync(path.join(repo, 'target-only.txt'))
    write('added-a.txt', 'recover this\n')
    write('added-b.txt', 'locked\n')
    const { rm: originalRm } = await vi.importActual<typeof fsPromises>('node:fs/promises')
    const removal = vi.spyOn(fsPromises, 'rm').mockImplementation(async (target, options) => {
      if (['added-b.txt', 'target-only.txt'].includes(path.basename(String(target)))) {
        throw new Error('file is locked')
      }
      return originalRm(target, options)
    })
    try {
      const failure = await restoreSnapshot(repo, before.commit, 'recovery').catch(
        (error: unknown) => error,
      )
      expect(failure).toBeInstanceOf(RestoreSnapshotError)
      if (!(failure instanceof RestoreSnapshotError))
        throw new Error('expected recovery checkpoint')
      expect(failure.errors).toHaveLength(2)
      await clearSnapshotRefs(repo)
      git('gc', '--prune=now')
      expect(git('show', `${failure.snapshot.commit}:added-a.txt`)).toBe('recover this\n')
    } finally {
      removal.mockRestore()
    }
  })

  it.each(['true', 'copies'])(
    'removes renamed files within the project scope with diff.renames=%s',
    async (renameMode) => {
      git('config', 'diff.renames', renameMode)
      git('config', 'core.quotePath', 'true')
      const project = path.join(repo, 'project [draft]')
      mkdirSync(project)
      const original = path.join(project, 'original 文档.ts')
      const renamed = path.join(project, 'renamed 文档.ts')
      writeFileSync(original, 'export const value = 1\n')
      git('add', '.')
      git('commit', '-m', 'nested project')
      const before = await takeSnapshot(project)

      renameSync(original, renamed)
      write('tracked.txt', 'sibling must stay\n')
      const after = await takeSnapshot(project)
      expect(git('diff', '--name-status', before.commit, after.commit)).toMatch(/^R100\t/)

      const replaced = await restoreSnapshot(project, before.commit)

      expect(readFileSync(original, 'utf8')).toBe('export const value = 1\n')
      expect(existsSync(renamed)).toBe(false)
      expect(read('tracked.txt')).toBe('sibling must stay\n')
      expect(await changedSince(project, before.commit)).toEqual([])

      await restoreSnapshot(project, replaced.commit)
      expect(existsSync(original)).toBe(false)
      expect(readFileSync(renamed, 'utf8')).toBe('export const value = 1\n')
      expect(read('tracked.txt')).toBe('sibling must stay\n')
    },
  )

  it('restores nested project files and removes new Unicode names without changing its sibling', async () => {
    const nested = path.join(repo, 'project with spaces')
    mkdirSync(nested)
    writeFileSync(path.join(nested, 'app.txt'), 'before\n')
    git('add', '.')
    git('commit', '-m', 'nested project')
    writeFileSync(path.join(nested, 'app.txt'), 'saved edit\n')
    const snapshot = await takeSnapshot(nested)
    write('tracked.txt', 'sibling must stay\n')
    writeFileSync(path.join(nested, 'app.txt'), 'after\n')
    writeFileSync(path.join(nested, '新 file.txt'), 'remove me\n')
    const replaced = await restoreSnapshot(nested, snapshot.commit)
    expect(readFileSync(path.join(nested, 'app.txt'), 'utf8')).toBe('saved edit\n')
    expect(existsSync(path.join(nested, '新 file.txt'))).toBe(false)
    expect(read('tracked.txt')).toBe('sibling must stay\n')
    await restoreSnapshot(nested, replaced.commit)
    expect(readFileSync(path.join(nested, '新 file.txt'), 'utf8')).toBe('remove me\n')
  })
  it('puts a modified file back to what it held', async () => {
    const before = await takeSnapshot(repo)
    write('tracked.txt', 'the agent went the wrong way\n')

    await restoreSnapshot(repo, before.commit)

    expect(read('tracked.txt')).toBe('original\n')
  })

  it('removes a file the agent created after the checkpoint', async () => {
    const before = await takeSnapshot(repo)
    write('agent-made-this.txt', 'noise\n')

    await restoreSnapshot(repo, before.commit)

    expect(existsSync(path.join(repo, 'agent-made-this.txt'))).toBe(false)
  })

  it('lists and removes more generated files than fit in a mebibyte of names', async () => {
    const before = await takeSnapshot(repo)
    mkdirSync(path.join(repo, 'generated'))
    // About 1.2 MiB of NUL-separated paths: past Node's default output buffer
    // for a child process, which an agent scaffolding a project reaches easily.
    const files = Array.from({ length: 7_200 }, (_, index) =>
      path.join('generated', `${String(index).padStart(5, '0')}-${'x'.repeat(144)}.txt`),
    )
    for (const file of files) write(file, '')

    expect(await changedSince(repo, before.commit)).toHaveLength(files.length)
    await restoreSnapshot(repo, before.commit)

    expect(existsSync(path.join(repo, files[0]!))).toBe(false)
    expect(existsSync(path.join(repo, files.at(-1)!))).toBe(false)
    // What this proves is the size of the name list, not speed: hashing, listing and removing
    // 7,200 files took more than 60 s on a loaded hosted Windows runner (virus scan on every
    // file), so the budget is generous.
  }, 240_000)

  it('brings back a file the agent deleted', async () => {
    write('will-be-deleted.txt', 'precious\n')
    git('add', '.')
    git('commit', '-m', 'second')
    const before = await takeSnapshot(repo)
    rmSync(path.join(repo, 'will-be-deleted.txt'))

    await restoreSnapshot(repo, before.commit)

    expect(read('will-be-deleted.txt')).toBe('precious\n')
  })

  it('hands back what it replaced, so the undo can itself be undone', async () => {
    const before = await takeSnapshot(repo)
    write('tracked.txt', 'work the user might actually want\n')

    const replaced = await restoreSnapshot(repo, before.commit)
    expect(read('tracked.txt')).toBe('original\n')

    // No sequence of restores can reach a state nobody can get back to.
    await restoreSnapshot(repo, replaced.commit)
    expect(read('tracked.txt')).toBe('work the user might actually want\n')
  })

  it('does not move the branch or invent a commit', async () => {
    const headBefore = git('rev-parse', 'HEAD').trim()
    const snapshot = await takeSnapshot(repo)
    write('tracked.txt', 'changed\n')

    await restoreSnapshot(repo, snapshot.commit)

    // A rollback restores files. It is not a commit, and it must not move the
    // user's branch under them.
    expect(git('rev-parse', 'HEAD').trim()).toBe(headBefore)
    expect(git('log', '--oneline').trim().split('\n')).toHaveLength(1)
  })

  it('leaves the staging area as the user arranged it', async () => {
    write('staged.txt', 'the user staged this\n')
    git('add', 'staged.txt')
    const before = git('status', '--porcelain')

    const snapshot = await takeSnapshot(repo)
    write('tracked.txt', 'the agent went the wrong way\n')
    await restoreSnapshot(repo, snapshot.commit)

    // `git checkout <commit> -- .` would stage everything it touched and hand
    // back a staging area the user did not arrange.
    expect(git('status', '--porcelain')).toBe(before)
  })

  it('restores a file inside a directory the agent created', async () => {
    write('tracked.txt', 'original\n')
    const before = await takeSnapshot(repo)
    mkdirSync(path.join(repo, 'nested'))
    write(path.join('nested', 'thing.txt'), 'new\n')

    await restoreSnapshot(repo, before.commit)

    expect(existsSync(path.join(repo, 'nested', 'thing.txt'))).toBe(false)
  })
})

describe('nested repositories', () => {
  // Agents scaffold apps and run `git init` or `git clone` in subfolders. The
  // outer repository only sees such a folder as a gitlink, so it can neither
  // snapshot its files nor bring them back, and must not break because of it.
  const nestedGit = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: path.join(repo, 'app'),
      windowsHide: true,
    }).toString()

  const initNested = (commit: boolean) => {
    mkdirSync(path.join(repo, 'app'))
    nestedGit('init', '-q', '-b', 'main')
    nestedGit('config', 'user.email', 'test@example.com')
    nestedGit('config', 'user.name', 'Test')
    write(path.join('app', 'index.js'), 'x\n')
    if (commit) {
      nestedGit('add', '.')
      nestedGit('commit', '-q', '-m', 'scaffold')
    }
  }

  it('snapshots the rest of the tree when a nested repository has no commit yet', async () => {
    initNested(false)
    write('tracked.txt', 'agent edit\n')
    write('new.txt', 'new\n')

    const snapshot = await takeSnapshot(repo)

    expect(git('show', `${snapshot.commit}:tracked.txt`)).toBe('agent edit\n')
    expect(git('show', `${snapshot.commit}:new.txt`)).toBe('new\n')
    expect(git('ls-tree', '--name-only', snapshot.commit)).not.toContain('app')
  })

  it('restores around a committed nested repository the agent created and leaves it intact', async () => {
    const checkpoint = await takeSnapshot(repo)
    initNested(true)
    write('tracked.txt', 'agent edit\n')

    await restoreSnapshot(repo, checkpoint.commit)

    expect(read('tracked.txt')).toBe('original\n')
    expect(read(path.join('app', 'index.js'))).toBe('x\n')
    expect(nestedGit('log', '--format=%s')).toBe('scaffold\n')
  })

  it('restores past a nested repository committed as a gitlink without deleting it', async () => {
    const checkpoint = await takeSnapshot(repo)
    initNested(true)
    git('add', 'app')
    git('commit', '-q', '-m', 'add app')
    write('tracked.txt', 'agent edit\n')

    await restoreSnapshot(repo, checkpoint.commit)

    expect(read('tracked.txt')).toBe('original\n')
    expect(read(path.join('app', 'index.js'))).toBe('x\n')
    expect(nestedGit('log', '--format=%s')).toBe('scaffold\n')
  })

  it('lists changes beside an uncommitted nested repository', async () => {
    const checkpoint = await takeSnapshot(repo)
    initNested(false)
    write('tracked.txt', 'agent edit\n')

    expect(await changedSince(repo, checkpoint.commit)).toEqual(['tracked.txt'])
  })

  it.each([
    ['without a commit', false],
    ['with a commit', true],
  ])('does not undo a restore over a file in one made since, %s', async (_, commit) => {
    const before = await takeSnapshot(repo)
    mkdirSync(path.join(repo, 'app'))
    write('app/index.js', 'the agent made this\n')
    const replaced = await restoreSnapshot(repo, before.commit)
    const files = await filesRestored(repo, before.commit, replaced.commit)
    expect(files).toEqual(['app/index.js'])
    rmSync(path.join(repo, 'app'), { recursive: true, force: true })
    initNested(commit)
    const edited = () => changedSinceRestore(repo, before.commit, replaced.commit, files)
    expect(await edited()).toEqual(['app/index.js'])
    expect(read('app/index.js')).toBe('x\n')

    // What the undo would write already stands there, or nothing does.
    write('app/index.js', 'the agent made this\n')
    expect(await edited()).toEqual([])
    rmSync(path.join(repo, 'app', 'index.js'))
    expect(await edited()).toEqual([])
  })

  it.each([
    ['untracked', false],
    ['committed as a gitlink', true],
  ])('saves the file in one that a restore writes over, %s', async (_, gitlink) => {
    mkdirSync(path.join(repo, 'app'))
    write('app/index.js', 'checkpoint\n')
    const checkpoint = await takeSnapshot(repo)
    rmSync(path.join(repo, 'app'), { recursive: true })
    initNested(true)
    write('app/index.js', 'edited, in no commit\n')
    if (gitlink) {
      git('add', 'app')
      git('commit', '-q', '-m', 'add app')
    }

    const replaced = await restoreSnapshot(repo, checkpoint.commit)
    expect(read('app/index.js')).toBe('checkpoint\n')
    expect(git('show', `${replaced.commit}:app/index.js`)).toBe('edited, in no commit\n')
    const files = await filesRestored(repo, checkpoint.commit, replaced.commit)
    expect(files).toContain('app/index.js')
    expect(await changedSinceRestore(repo, checkpoint.commit, replaced.commit, files)).toEqual([])

    await restoreSnapshot(repo, replaced.commit, undefined, files)
    expect(read('app/index.js')).toBe('edited, in no commit\n')
    expect(nestedGit('log', '--format=%s')).toBe('scaffold\n')
  })

  it('refuses to restore a file where a nested repository now has its folder', async () => {
    write('app', 'a file at the checkpoint\n')
    const checkpoint = await takeSnapshot(repo)
    rmSync(path.join(repo, 'app'))
    initNested(true)
    write('tracked.txt', 'agent edit\n')

    await expect(restoreSnapshot(repo, checkpoint.commit)).rejects.toThrow('"app" is a folder now')

    expect(nestedGit('log', '--format=%s')).toBe('scaffold\n')
    expect(read(path.join('app', 'index.js'))).toBe('x\n')
    expect(read('tracked.txt')).toBe('agent edit\n')
  })

  it('refuses to restore a file where a committed submodule now has its folder', async () => {
    write('app', 'a file at the checkpoint\n')
    git('add', 'app')
    git('commit', '-q', '-m', 'app file')
    const checkpoint = await takeSnapshot(repo)
    git('rm', '-q', 'app')
    initNested(true)
    git('add', 'app')
    git('commit', '-q', '-m', 'app repository')

    await expect(restoreSnapshot(repo, checkpoint.commit)).rejects.toThrow('"app" is a folder now')

    expect(nestedGit('log', '--format=%s')).toBe('scaffold\n')
  })

  it('refuses to restore a file where a folder now holds ignored files', async () => {
    write('.gitignore', '*.log\n')
    git('add', '.gitignore')
    git('commit', '-q', '-m', 'ignore logs')
    write('tool', 'a file at the checkpoint\n')
    const checkpoint = await takeSnapshot(repo)
    rmSync(path.join(repo, 'tool'))
    mkdirSync(path.join(repo, 'tool'))
    write(path.join('tool', 'run.log'), 'ignored\n')

    await expect(restoreSnapshot(repo, checkpoint.commit)).rejects.toThrow('"tool" is a folder now')

    expect(read(path.join('tool', 'run.log'))).toBe('ignored\n')
  })

  it('restores a file over a folder whose files the undo brings back', async () => {
    write('tool', 'a file at the checkpoint\n')
    const checkpoint = await takeSnapshot(repo)
    rmSync(path.join(repo, 'tool'))
    mkdirSync(path.join(repo, 'tool'))
    write(path.join('tool', 'main.js'), 'agent\n')

    const replaced = await restoreSnapshot(repo, checkpoint.commit)
    expect(read('tool')).toBe('a file at the checkpoint\n')

    await restoreSnapshot(repo, replaced.commit)
    expect(read(path.join('tool', 'main.js'))).toBe('agent\n')
  })
})

it('resolves checkpoint storage from checkout, nested directory, and saved Git directory', async () => {
  const nested = path.join(repo, 'nested')
  mkdirSync(nested)
  const common = await checkpointRepository(repo)
  expect(await checkpointRepository(nested)).toBe(common)
  expect(await checkpointRepository(common)).toBe(common)
})

it.runIf(process.platform === 'win32')(
  'shares checkpoint storage across Windows long paths, short aliases, and linked worktrees',
  async (context) => {
    const alias = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); (New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:TASTECODE_CHECKPOINT_ALIAS).ShortPath',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, TASTECODE_CHECKPOINT_ALIAS: repo },
      },
    ).trim()
    if (alias.toLowerCase() === repo.toLowerCase()) {
      context.skip('The temporary volume does not provide Windows short-path aliases')
    }
    expect(statSync(alias).ino).toBe(statSync(repo).ino)
    const nested = path.join(alias, 'nested')
    mkdirSync(nested)
    const worktree = path.join(repo, 'linked-worktree')
    git('worktree', 'add', '--detach', worktree, 'HEAD')

    const common = await checkpointRepository(repo)
    expect(await checkpointRepository(alias)).toBe(common)
    expect(await checkpointRepository(nested)).toBe(common)
    expect(await checkpointRepository(worktree)).toBe(common)
    expect(await checkpointRepository(path.join(alias, '.git'))).toBe(common)

    const independent = path.join(repo, 'independent')
    git('init', independent)
    expect(await checkpointRepository(independent)).not.toBe(common)
  },
  // Only PowerShell tells the short name, and on a busy runner it alone took over 40 s to start.
  120_000,
)

it.each(['checkout', 'git-directory'])(
  'prunes history with a saved %s without dropping unsupported-provider checkpoints',
  async (savedPath) => {
    const data = mkdtempSync(path.join(os.tmpdir(), 'harness-prune-checkpoints-'))
    const location = path.join(data, 'tastecode.db')
    let store: Store | undefined
    try {
      store = new Store(location)
      store.addProject(repo)
      for (const id of ['old', 'retained']) {
        store.addThread({
          id,
          projectPath: repo,
          provider: 'codex',
          title: id,
        })
        write('tracked.txt', `${id}\n`)
        const snapshot = await takeSnapshot(repo)
        store.addCheckpoint({
          threadId: id,
          seq: 0,
          commit: snapshot.commit,
          label: id,
        })
        await retainCheckpoint(repo, store.checkpointNamespace, snapshot.commit)
      }
      store.closeThread('old')
      const retained = store.checkpoints('retained')[0]!.commit
      const removed = store.checkpoints('old')[0]!.commit
      const namespace = store.checkpointNamespace
      store.recordCheckpointRepository(
        savedPath === 'checkout' ? repo : await checkpointRepository(repo),
      )
      store.close()
      store = undefined
      const raw = new DatabaseSync(location)
      try {
        raw.prepare('UPDATE threads SET provider = ? WHERE id = ?').run('nightly-only', 'retained')
      } finally {
        raw.close()
      }
      await runHistoryCli(
        [
          'prune',
          '--before',
          '2099-01-01',
          '--archive',
          path.join(data, 'archive.ndjson'),
          '--apply',
        ],
        { HARNESS_DATA_DIR: data },
        () => undefined,
      )
      expect(
        git('for-each-ref', '--format=%(refname)', `refs/harness/checkpoints/${namespace}`),
      ).toBe(`refs/harness/checkpoints/${namespace}/${retained}\n`)
      expect(
        git(
          'for-each-ref',
          '--format=%(refname)',
          `refs/harness/checkpoints/${namespace}/${removed}`,
        ),
      ).toBe('')
      git('gc', '--prune=now')
      expect(git('show', `${retained}:tracked.txt`)).toBe('retained\n')
    } finally {
      store?.close()
      rmSync(data, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      })
    }
  },
)

describe('changedSince', () => {
  it('lists nothing when the agent has not written', async () => {
    const snapshot = await takeSnapshot(repo)
    expect(await changedSince(repo, snapshot.commit)).toEqual([])
  })

  it('names what changed since the checkpoint', async () => {
    const snapshot = await takeSnapshot(repo)
    write('tracked.txt', 'changed\n')
    write('added.txt', 'new\n')

    const changed = await changedSince(repo, snapshot.commit)
    expect(changed.sort()).toEqual(['added.txt', 'tracked.txt'])
  })
})

it('keeps legacy checkpoint batches after cache removal and Git garbage collection', async () => {
  const tree = git('rev-parse', 'HEAD^{tree}').trim()
  // One git process writes all 257 commit objects. A commit-tree process each took most of a
  // minute on a Windows runner (CI 42109425713).
  const bodies = mkdtempSync(path.join(os.tmpdir(), 'harness-cp-legacy-'))
  const files = Array.from({ length: 257 }, (_, index) => {
    const file = path.join(bodies, `${index}.txt`)
    writeFileSync(
      file,
      `tree ${tree}\nauthor Test <test@example.com> 1700000000 +0000\ncommitter Test <test@example.com> 1700000000 +0000\n\nLegacy checkpoint ${index}\n`,
    )
    return file
  })
  const commits = new Set(
    execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin-paths'], {
      cwd: repo,
      input: `${files.join('\n')}\n`,
      windowsHide: true,
    })
      .toString()
      .trim()
      .split('\n'),
  )
  removeTestFolder(bodies)
  expect(commits.size).toBe(257)
  const [first, second] = [...commits]
  await retainCheckpoint(repo, 'legacy-data', first!)
  // Repair a stale ref as well as creating the missing refs in multiple batches.
  git('update-ref', `refs/harness/checkpoints/legacy-data/${second}`, first!)
  await retainCheckpoints(repo, 'legacy-data', commits)
  await clearSnapshotRefs(repo)
  git('gc', '--prune=now')
  const references = git(
    'for-each-ref',
    '--format=%(refname) %(objectname)',
    'refs/harness/checkpoints/legacy-data/',
  )
    .trim()
    .split('\n')
  expect(new Set(references)).toEqual(
    new Set(
      [...commits].map((commit) => `refs/harness/checkpoints/legacy-data/${commit} ${commit}`),
    ),
  )
  const objects = execFileSync('git', ['cat-file', '--batch-check=%(objecttype)'], {
    cwd: repo,
    input: [...commits].join('\n') + '\n',
    windowsHide: true,
  }).toString()
  expect(objects.trim().split('\n')).toEqual(Array.from(commits, () => 'commit'))
}, 60_000)

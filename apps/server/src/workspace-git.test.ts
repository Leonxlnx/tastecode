import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DubiousOwnership } from './git-ownership.js'
import {
  COMMIT_TIMEOUT_MS,
  commitCheckout,
  commitFiles,
  createCheckoutBranch,
  gitError,
  pushCheckout,
  checkHead,
  runGitCommand,
  stoppable,
  stopWrites,
  undoCommit,
  type GitCommand,
} from './workspace-git.js'

const temporary: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  // git on Windows can hold a handle in the folder for a moment after it exits.
  await Promise.all(
    temporary
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 5 })),
  )
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).trim()
}

async function folder(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'harness-workspace-git-'))
  temporary.push(root)
  // Never discover a repository above the temporary folder.
  vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(root))
  return root
}

/** A checkout on `main` with one commit, cloned from a bare remote on disk. */
async function checkout(): Promise<{ root: string; work: string; remote: string }> {
  const root = await folder()
  const remote = path.join(root, 'remote.git')
  const work = path.join(root, 'work')
  git(root, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'init', '-q', '-b', 'main', work)
  git(work, 'config', 'user.email', 'test@example.com')
  git(work, 'config', 'user.name', 'Test')
  git(work, 'config', 'commit.gpgsign', 'false')
  git(work, 'config', 'core.autocrlf', 'false')
  git(work, 'config', 'core.hooksPath', path.join(root, 'no-hooks'))
  await writeFile(path.join(work, 'tracked.txt'), 'one\n')
  git(work, 'add', 'tracked.txt')
  git(work, 'commit', '-q', '-m', 'first')
  git(work, 'remote', 'add', 'origin', remote)
  git(work, 'push', '-q', '-u', 'origin', 'main')
  return { root, work, remote }
}

/** A merge that stops at `files`, each `[before, on main, on the merged branch]`; null: deleted. */
async function conflicted(
  work: string,
  files: Record<string, [string | Buffer, string | Buffer | null, string | Buffer | null]>,
): Promise<void> {
  const put = async (at: 0 | 1 | 2) => {
    for (const [name, versions] of Object.entries(files)) {
      const file = path.join(work, name)
      const version = versions[at]
      if (version === null) await rm(file)
      else await writeFile(file, version)
    }
    git(work, 'add', '--all')
    git(work, 'commit', '-q', '--allow-empty', '-m', `version ${at}`)
  }
  await put(0)
  git(work, 'switch', '-q', '-c', 'other')
  await put(2)
  git(work, 'switch', '-q', 'main')
  await put(1)
  expect(() => git(work, 'merge', '-q', 'other')).toThrow()
}

it('pins the confirmed commit and refuses a moved branch or target', async () => {
  const { work, remote } = await checkout()
  const before = git(work, 'rev-parse', 'HEAD')
  git(work, 'branch', 'other')
  git(work, 'commit', '--allow-empty', '-m', 'two')
  const expected = { branch: 'main', headOid: git(work, 'rev-parse', 'HEAD') }
  git(work, 'commit', '--amend', '--allow-empty', '-m', 'replacement')
  await expect(pushCheckout(work, runGitCommand, undefined, expected)).rejects.toThrow(
    'checkout changed',
  )
  expect(git(remote, 'rev-parse', 'main')).toBe(before)
  expected.headOid = git(work, 'rev-parse', 'HEAD')
  git(work, 'branch', '-f', 'other', 'HEAD')
  await expect(
    checkHead(work, { ...expected, targetOid: before }, runGitCommand, 'other'),
  ).rejects.toThrow('checkout changed')
  await pushCheckout(work, runGitCommand, undefined, expected)
  expect(git(remote, 'rev-parse', 'main')).toBe(expected.headOid)
  git(work, 'switch', 'other')
  await expect(checkHead(work, expected)).rejects.toThrow('checkout changed')
})

const committedFiles = (work: string) =>
  git(work, '-c', 'core.quotePath=false', 'show', '--name-status', '--format=', 'HEAD').split('\n')

/** A pre-commit hook of the checkout. */
async function hook(root: string, work: string, script: string): Promise<void> {
  const hooks = path.join(root, 'hooks')
  await mkdir(hooks)
  await writeFile(path.join(hooks, 'pre-commit'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  git(work, 'config', 'core.hooksPath', hooks)
}

/**
 * Git's own test switch refuses the repository as if another account owned
 * it, and an empty global config keeps this machine's safe.directory out.
 */
async function asAnotherOwner(root: string): Promise<void> {
  const config = path.join(root, 'empty.gitconfig')
  await writeFile(config, '')
  vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
  vi.stubEnv('GIT_CONFIG_GLOBAL', config)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
}

describe('committing a checkout', () => {
  it('commits tracked and untracked changes with the message from stdin', async () => {
    const { work } = await checkout()
    await writeFile(path.join(work, 'tracked.txt'), 'two\n')
    await writeFile(path.join(work, 'new.txt'), 'new\n')
    const message = 'feat: say "two"\n\nThe body keeps $HOME, %PATH% & `ticks`.\n# not a comment'

    const result = await commitCheckout(work, { message, includeUntracked: true })

    expect(result).toEqual({ commit: git(work, 'rev-parse', 'HEAD'), branch: 'main' })
    expect(git(work, 'log', '-1', '--format=%B')).toBe(message)
    expect(git(work, 'status', '--porcelain')).toBe('')
  })

  it('leaves untracked files out when asked', async () => {
    const { work } = await checkout()
    await writeFile(path.join(work, 'tracked.txt'), 'two\n')
    await writeFile(path.join(work, 'new.txt'), 'new\n')

    await commitCheckout(work, { message: 'fix: tracked only', includeUntracked: false })

    expect(git(work, 'show', '--name-only', '--format=', 'HEAD')).toBe('tracked.txt')
    expect(git(work, 'status', '--porcelain')).toBe('?? new.txt')
  })

  it('commits only the project folder when the project is a repository subfolder', async () => {
    const { work } = await checkout()
    const project = path.join(work, 'apps', 'web')
    await mkdir(project, { recursive: true })
    await writeFile(path.join(project, 'inside.txt'), 'in\n')
    await writeFile(path.join(work, 'outside.txt'), 'out\n')
    await writeFile(path.join(work, 'tracked.txt'), 'staged elsewhere\n')
    git(work, 'add', 'tracked.txt')

    await commitCheckout(project, { message: 'feat(web): inside', includeUntracked: true })

    expect(git(work, 'show', '--name-only', '--format=', 'HEAD')).toBe('apps/web/inside.txt')
    expect(git(work, 'status', '--porcelain').split('\n').sort()).toEqual([
      '?? outside.txt',
      'M  tracked.txt',
    ])
  })

  it('says when there is nothing to commit', async () => {
    const { work } = await checkout()
    await expect(
      commitCheckout(work, { message: 'chore: nothing', includeUntracked: true }),
    ).rejects.toThrow('There is nothing to commit.')
  })

  it('refuses to stage a file that still has merge conflicts', async () => {
    const { work } = await checkout()
    await conflicted(work, {
      'tracked.txt': ['one\n', 'main\n', 'other\n'],
      'Grüße.txt': ['one\n', 'main\n', 'other\n'],
    })
    await writeFile(path.join(work, 'tracked.txt'), 'both\n')

    await expect(
      commitCheckout(work, { message: 'merge', includeUntracked: true }),
    ).rejects.toThrow('Resolve the merge conflicts before committing: Grüße.txt.')
    expect(git(work, 'diff', '--name-only', '--diff-filter=U').split('\n')).toHaveLength(2)
  })

  it('commits a merge whose conflicts were resolved in the files', async () => {
    const { work } = await checkout()
    await conflicted(work, { 'tracked.txt': ['one\n', 'main\n', 'other\n'] })
    // A title underlined as git underlines its middle line is no conflict.
    await writeFile(path.join(work, 'tracked.txt'), 'Both\n=======\n')

    await commitCheckout(work, { message: 'merge', includeUntracked: true })

    expect(git(work, 'show', 'HEAD:tracked.txt')).toBe('Both\n=======')
    expect(git(work, 'rev-list', '--parents', '-1', 'HEAD').split(' ')).toHaveLength(3)
    expect(git(work, 'status', '--porcelain')).toBe('')
  })

  it('never picks a version of a file git wrote no conflict marks into', async () => {
    const { work } = await checkout()
    await conflicted(work, {
      '.gitattributes': ['*.lock -merge\n', '*.lock -merge\n', '*.lock -merge\n'],
      'image.bin': [Buffer.from([0, 1]), Buffer.from([0, 2]), Buffer.from([0, 3])],
      'gone.txt': ['one\n', null, 'other\n'],
      'own.lock': ['one\n', 'main\n', 'other\n'],
    })

    const refused = await commitCheckout(work, { message: 'merge', includeUntracked: true }).catch(
      (error: unknown) => (error as Error).message,
    )
    expect(refused).toBe(
      'Git can’t tell which version to keep of gone.txt, image.bin, own.lock. Choose one in a terminal with git add or git rm, then commit again.',
    )
    expect(git(work, 'ls-files', '--unmerged')).not.toBe('')
    // Chosen there, it goes on.
    git(work, 'add', 'gone.txt', 'image.bin', 'own.lock')
    await commitCheckout(work, { message: 'merge', includeUntracked: true })
    expect(git(work, 'status', '--porcelain')).toBe('')
  })

  it('stops with the hook it waits for, and only while one runs', async () => {
    const { root, work } = await checkout()
    const begun = path.join(root, 'begun').replaceAll('\\', '/')
    await hook(root, work, `echo x > '${begun}'\nsleep 100`)
    await writeFile(path.join(work, 'tracked.txt'), 'two\n')
    const head = git(work, 'rev-parse', 'HEAD')

    expect(stopWrites(work)).toBe(false)
    const commit = stoppable(work, (signal) =>
      commitCheckout(work, { message: 'x', includeUntracked: true }, runGitCommand, signal),
    ).catch((error: unknown) => (error as Error).message)
    await vi.waitFor(() => expect(existsSync(begun)).toBe(true), { timeout: 60_000 })
    expect(stopWrites(work)).toBe(true)
    expect(await commit).toMatch(/^Stopped\./)
    expect(git(work, 'rev-parse', 'HEAD')).toBe(head)
    expect(stopWrites(work)).toBe(false)
  })

  it('gives staging and hooks one limit together, and a push one for its silence', async () => {
    const { work } = await checkout()
    await writeFile(path.join(work, 'tracked.txt'), 'two\n')
    const given: { command: string; timeoutMs: number; quietMs?: number | undefined }[] = []
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const slow: GitCommand = async (cwd, args, options) => {
      if (options?.userAction)
        given.push({
          command: args[0]!,
          timeoutMs: options.timeoutMs!,
          ...(options.quietMs === undefined ? {} : { quietMs: options.quietMs }),
        })
      if (args[0] === 'add') now += 4 * 60_000
      return runGitCommand(cwd, args, options)
    }
    try {
      await commitCheckout(work, { message: 'x', includeUntracked: true }, slow)
      await pushCheckout(work, slow)
    } finally {
      clock.mockRestore()
    }
    expect(given).toEqual([
      { command: 'add', timeoutMs: 10 * 60_000 },
      { command: 'commit', timeoutMs: 6 * 60_000 },
      { command: 'push', timeoutMs: 60 * 60_000, quietMs: 10 * 60_000 },
    ])
  })

  it("reports a hook's refusal in its own words", async () => {
    const { root, work } = await checkout()
    await hook(root, work, 'echo "hint: ignored" >&2\necho "lint failed: tracked.txt" >&2\nexit 1')
    await writeFile(path.join(work, 'tracked.txt'), 'two\n')

    await expect(
      commitCheckout(work, { message: 'fix: blocked', includeUntracked: true }),
    ).rejects.toThrow('lint failed: tracked.txt')
  })

  it('refuses a folder that is not a checkout', async () => {
    await expect(
      commitCheckout(await folder(), { message: 'x', includeUntracked: true }),
    ).rejects.toThrow('This folder is not a git checkout.')
  })

  it('says git refuses a checkout another user owns, not that there is none', async () => {
    const { root, work } = await checkout()
    await asAnotherOwner(root)
    const refused = await commitCheckout(work, { message: 'x', includeUntracked: true }).catch(
      (error: unknown) => error,
    )
    expect(refused).toBeInstanceOf(DubiousOwnership)
    expect((refused as DubiousOwnership).message).toContain(work)
  })
  // Every step spawns git, which takes a while on a busy Windows machine.
}, 120_000)

describe('committing chosen files of a checkout', () => {
  it('takes changed, new, deleted and renamed ones and leaves the rest as it was', async () => {
    const { work } = await checkout()
    for (const name of ['gone.txt', 'old name.txt', 'other.txt', 'staged.txt'])
      await writeFile(path.join(work, name), `${name}\nwith\nlines\n`)
    git(work, 'add', '--all')
    git(work, 'commit', '-q', '-m', 'more')
    await writeFile(path.join(work, 'tracked.txt'), 'two\n')
    await writeFile(path.join(work, 'other.txt'), 'not yet\n')
    await writeFile(path.join(work, 'staged.txt'), 'staged\n')
    git(work, 'add', 'staged.txt')
    await rm(path.join(work, 'gone.txt'))
    git(work, 'mv', 'old name.txt', 'Grüße [1].txt')
    await writeFile(path.join(work, 'new.txt'), 'new\n')
    await writeFile(path.join(work, 'later.txt'), 'later\n')

    const result = await commitFiles(work, {
      message: 'feat: some',
      files: ['tracked.txt', 'gone.txt', 'old name.txt', 'Grüße [1].txt', 'new.txt'],
    })

    expect(result).toEqual({ commit: git(work, 'rev-parse', 'HEAD'), branch: 'main' })
    expect(committedFiles(work)).toEqual([
      'R100\told name.txt\tGrüße [1].txt',
      'D\tgone.txt',
      'A\tnew.txt',
      'M\ttracked.txt',
    ])
    expect(git(work, 'status', '--porcelain').split('\n')).toEqual([
      'M other.txt',
      'M  staged.txt',
      '?? later.txt',
    ])
  })

  it('names files from the top of the repository, also for a project further down', async () => {
    const { work } = await checkout()
    const project = path.join(work, 'apps', 'web')
    await mkdir(project, { recursive: true })
    await writeFile(path.join(project, 'one.txt'), 'one\n')
    await writeFile(path.join(project, 'two.txt'), 'two\n')

    await commitFiles(project, { message: 'one', files: ['apps/web/one.txt'] })

    expect(committedFiles(work)).toEqual(['A\tapps/web/one.txt'])
    expect(git(work, 'status', '--porcelain')).toBe('?? apps/web/two.txt')
  })

  it('says why a part of a merge, a file that went back, or no checkout makes no commit', async () => {
    const { work } = await checkout()
    const failure = (cwd: string, files: string[]) =>
      commitFiles(cwd, { message: 'x', files }).catch((error: unknown) => (error as Error).message)
    expect(await failure(work, ['tracked.txt'])).toBe('There is nothing to commit.')
    expect(await failure(work, ['never-there.txt'])).toBe(
      'Some of these files changed in the meantime. Look at them, then commit again.',
    )
    await conflicted(work, { 'tracked.txt': ['one\n', 'main\n', 'other\n'] })
    await writeFile(path.join(work, 'tracked.txt'), 'both\n')
    expect(await failure(work, ['tracked.txt'])).toBe(
      'A merge is committed whole. Choose every file, then commit again.',
    )
    expect(await failure(await folder(), ['x'])).toBe('This folder is not a git checkout.')
  })

  it('gives a long list of new files the time and room of the commit', async () => {
    const { work } = await checkout()
    const asked: Parameters<GitCommand>[2][] = []
    const slow: GitCommand = (cwd, args, options) => {
      if (!args.includes('--others')) return runGitCommand(cwd, args, options)
      asked.push(options)
      return Promise.resolve({ code: -1, stdout: '', stderr: 'Git did not finish in time.' })
    }

    await expect(commitFiles(work, { message: 'x', files: ['tracked.txt'] }, slow)).rejects.toThrow(
      'Git did not finish in time.',
    )
    expect(asked[0]?.timeoutMs).toBe(COMMIT_TIMEOUT_MS)
    expect(asked[0]?.maxBuffer).toBeGreaterThan(100_000_000)
  })
}, 120_000)

describe('taking back a commit', () => {
  it('leaves its changes as they were, ready to commit again', async () => {
    const { work } = await checkout()
    const before = git(work, 'rev-parse', 'HEAD')
    await writeFile(path.join(work, 'tracked.txt'), 'two\n')
    await writeFile(path.join(work, 'new.txt'), 'new\n')
    const { commit } = await commitCheckout(work, { message: 'oops', includeUntracked: true })
    // Changed again since: that stays too.
    await writeFile(path.join(work, 'tracked.txt'), 'three\n')

    await undoCommit(work, commit)

    expect(git(work, 'rev-parse', 'HEAD')).toBe(before)
    expect(git(work, 'symbolic-ref', '--short', 'HEAD')).toBe('main')
    expect(await readFile(path.join(work, 'tracked.txt'), 'utf8')).toBe('three\n')
    const again = await commitCheckout(work, { message: 'right', includeUntracked: true })
    expect(again.commit).toBe(git(work, 'rev-parse', 'HEAD'))
    expect(committedFiles(work)).toEqual(['A\tnew.txt', 'M\ttracked.txt'])
  })

  it('takes back the first commit of all', async () => {
    const work = await folder()
    git(work, 'init', '-q', '-b', 'main')
    git(work, 'config', 'user.email', 'test@example.com')
    git(work, 'config', 'user.name', 'Test')
    git(work, 'config', 'commit.gpgsign', 'false')
    await writeFile(path.join(work, 'one.txt'), 'one\n')
    const { commit } = await commitCheckout(work, { message: 'first', includeUntracked: true })
    await undoCommit(work, commit)
    expect(git(work, 'status', '--porcelain')).toBe('A  one.txt')
  })

  it('refuses one that is pushed, no longer the last, or a merge', async () => {
    const { work } = await checkout()
    const failure = (commit: string) =>
      undoCommit(work, commit).catch((error: unknown) => (error as Error).message)
    const first = git(work, 'rev-parse', 'HEAD')
    expect(await failure(first)).toBe('This commit is pushed already, so it stays.')
    git(work, 'switch', '-q', '-c', 'side')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'side')
    git(work, 'switch', '-q', 'main')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'second')
    expect(await failure(first)).toBe('There is a newer commit, so this one stays.')
    git(work, 'merge', '-q', '--no-edit', 'side')
    const merge = git(work, 'rev-parse', 'HEAD')
    expect(await failure(merge)).toBe('A merge can’t be undone here.')
    expect(git(work, 'rev-parse', 'HEAD')).toBe(merge)
  })
}, 120_000)

describe('pushing a checkout', () => {
  it('refuses a folder that is not a checkout, and names an ownership refusal', async () => {
    await expect(pushCheckout(await folder())).rejects.toThrow('This folder is not a git checkout.')

    const { root, work } = await checkout()
    await asAnotherOwner(root)
    const refused = await pushCheckout(work).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(DubiousOwnership)
    expect((refused as DubiousOwnership).message).toContain(work)
  })

  it('publishes a new branch under its own name and tracks it', async () => {
    const { work, remote } = await checkout()
    git(work, 'switch', '-q', '-c', 'feature/review-push')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'work')

    expect(await pushCheckout(work)).toEqual({ branch: 'feature/review-push', remote: 'origin' })
    expect(git(remote, 'rev-parse', 'refs/heads/feature/review-push')).toBe(
      git(work, 'rev-parse', 'HEAD'),
    )
    expect(git(work, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature/review-push')
  })

  it('pushes new commits of a tracked branch', async () => {
    const { work, remote } = await checkout()
    git(work, 'commit', '-q', '--allow-empty', '-m', 'second')

    expect(await pushCheckout(work)).toEqual({ branch: 'main', remote: 'origin' })
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(git(work, 'rev-parse', 'HEAD'))
  })

  it('never pushes a branch into the differently named branch it tracks', async () => {
    const { work, remote } = await checkout()
    const main = git(remote, 'rev-parse', 'refs/heads/main')
    git(work, 'switch', '-q', '-c', 'started-from-main', '--track', 'origin/main')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'work')

    await pushCheckout(work)

    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(main)
    expect(git(remote, 'rev-parse', 'refs/heads/started-from-main')).toBe(
      git(work, 'rev-parse', 'HEAD'),
    )
    expect(git(work, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/started-from-main')
  })

  it("pushes a fork's pull request to the branch it came from, as gh left it set", async () => {
    const { root, work, remote } = await checkout()
    const fork = path.join(root, 'fork.git')
    git(root, 'init', '-q', '--bare', '-b', 'main', fork)
    // gh names the branch owner/main when the fork's is called like the default branch.
    git(work, 'switch', '-q', '-c', 'mara/main')
    for (const [key, value] of [
      ['remote', fork],
      ['pushRemote', fork],
      ['merge', 'refs/heads/main'],
    ] as const)
      git(work, 'config', `branch.mara/main.${key}`, value)
    git(work, 'commit', '-q', '--allow-empty', '-m', 'for mara')

    expect(await pushCheckout(work)).toEqual({ branch: 'mara/main', remote: fork })

    expect(git(fork, 'rev-parse', 'refs/heads/main')).toBe(git(work, 'rev-parse', 'HEAD'))
    // Nothing of it on origin, and the next pull still comes from the fork.
    expect(git(remote, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main')
    expect(git(work, 'config', 'branch.mara/main.remote')).toBe(fork)
  })

  it("refuses a pull request's branch only its author can push to", async () => {
    const { work, remote } = await checkout()
    git(work, 'switch', '-q', '-c', 'fix.a+b')
    git(work, 'config', 'branch.fix.a+b.remote', 'origin')
    git(work, 'config', 'branch.fix.a+b.pushRemote', 'origin')
    git(work, 'config', 'branch.fix.a+b.merge', 'refs/pull/12/head')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'work')

    await expect(pushCheckout(work)).rejects.toThrow(
      'Only the author of pull request #12 can push to its branch. Start a new branch to push this work.',
    )
    expect(git(remote, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main')
  })

  it('never forces over commits the checkout does not have', async () => {
    const { root, work, remote } = await checkout()
    const other = path.join(root, 'other')
    git(root, 'clone', '-q', remote, other)
    git(
      other,
      '-c',
      'user.email=o@example.com',
      '-c',
      'user.name=O',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'theirs',
    )
    git(other, 'push', '-q', 'origin', 'main')
    const theirs = git(remote, 'rev-parse', 'refs/heads/main')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'mine')

    await expect(pushCheckout(work)).rejects.toThrow(
      /^origin has commits this branch does not have\. Pull them first, then push again\.\ngit pull --no-rebase --no-edit origin main$/,
    )
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(theirs)

    // The command it names does it. A name a shell would read is never put into one.
    git(work, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main')
    await expect(pushCheckout(work)).resolves.toEqual({ branch: 'main', remote: 'origin' })
    git(work, 'switch', '-q', '-c', 'a;b')
    await pushCheckout(work)
    git(work, 'commit', '-q', '--allow-empty', '--amend', '-m', 'other')
    await expect(pushCheckout(work)).rejects.toThrow(/then push again\.$/)
  })

  it('says what to do without a connection, on a protected branch and without access', async () => {
    const { work } = await checkout()
    const refused = (stderr: string) =>
      pushCheckout(work, async (cwd, args, options) =>
        args[0] === 'push' ? { code: 128, stdout: '', stderr } : runGitCommand(cwd, args, options),
      ).catch((error: Error) => error.message)
    const offline = 'Could not reach origin. Check your connection, then push again.'
    expect(
      await refused(
        "fatal: unable to access 'https://github.com/acme/editor.git/': Could not resolve host: github.com\n",
      ),
    ).toBe(offline)
    expect(
      await refused(
        'ssh: connect to host github.com port 22: Connection timed out\nfatal: Could not read from remote repository.\n',
      ),
    ).toBe(offline)
    expect(
      await refused(
        'remote: error: GH006: Protected branch update failed for refs/heads/main.\n ! [remote rejected] main -> main (protected branch hook declined)\n',
      ),
    ).toBe('main is protected on origin. Start a new branch, then open a pull request.')
    expect(
      await refused(
        'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n',
      ),
    ).toBe(
      'origin did not accept your sign-in, or you may not push there.\ngit@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.',
    )
    // A hook's own words are not taken for the remote's.
    const hook =
      "connect ECONNREFUSED: Connection refused\nerror: failed to push some refs to 'origin'"
    expect(await refused(`${hook}\n`)).toBe(hook)
  })

  it('refuses a detached HEAD, an unborn branch and a checkout without a remote', async () => {
    const { work } = await checkout()
    git(work, 'switch', '-q', '--detach')
    await expect(pushCheckout(work)).rejects.toThrow('Check out a branch before pushing.')

    git(work, 'switch', '-q', '--orphan', 'empty')
    await expect(pushCheckout(work)).rejects.toThrow('Commit something before pushing.')

    const local = await folder()
    git(local, 'init', '-q', '-b', 'main')
    git(
      local,
      '-c',
      'user.email=t@example.com',
      '-c',
      'user.name=T',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'x',
    )
    await expect(pushCheckout(local)).rejects.toThrow('This checkout has no remote to push to.')
  })
  // Every step spawns git, which takes a while on a busy Windows machine.
}, 120_000)

describe('starting a branch', () => {
  it('switches to a new branch at HEAD and keeps the uncommitted changes', async () => {
    const { work } = await checkout()
    await writeFile(path.join(work, 'tracked.txt'), 'two\n')
    await writeFile(path.join(work, 'new.txt'), 'new\n')
    const before = git(work, 'rev-parse', 'HEAD')

    expect(await createCheckoutBranch(work, 'fix-the-login')).toEqual({ branch: 'fix-the-login' })

    expect(git(work, 'symbolic-ref', '--short', 'HEAD')).toBe('fix-the-login')
    expect(git(work, 'rev-parse', 'HEAD')).toBe(before)
    expect(
      git(work, 'status', '--porcelain')
        .split('\n')
        .map((line) => line.trim())
        .sort(),
    ).toEqual(['?? new.txt', 'M tracked.txt'])
    // main is where it was: nothing was committed there.
    expect(git(work, 'rev-parse', 'main')).toBe(before)
  })

  it('never resets a branch that already exists', async () => {
    const { work } = await checkout()
    git(work, 'branch', 'taken')
    await expect(createCheckoutBranch(work, 'taken')).rejects.toThrow(
      'A branch named taken already exists.',
    )
    expect(git(work, 'symbolic-ref', '--short', 'HEAD')).toBe('main')
  })

  it.each(['-f', '--orphan', 'has space', 'a..b', 'end.lock', 'x~1', '@', 'HEAD', ''])(
    'refuses %j as a branch name',
    async (name) => {
      const { work } = await checkout()
      await expect(createCheckoutBranch(work, name)).rejects.toThrow('can’t be a branch name')
      expect(git(work, 'symbolic-ref', '--short', 'HEAD')).toBe('main')
    },
  )

  it('refuses a folder that is not a checkout', async () => {
    const root = await folder()
    await expect(createCheckoutBranch(root, 'feature')).rejects.toThrow(
      'This folder is not a git checkout.',
    )
  })
})

describe('git error text', () => {
  it('keeps git explaining itself without hints or credentials', () => {
    const error = gitError(
      {
        code: 128,
        stdout: '',
        stderr: [
          'remote: Permission to team/repo.git denied to someone.',
          "fatal: unable to access 'https://someone:ghp_secret@github.com/team/repo.git/': The requested URL returned error: 403",
          'hint: try again',
        ].join('\n'),
      },
      'fallback',
    )
    expect(error.message).toBe(
      [
        'remote: Permission to team/repo.git denied to someone.',
        "fatal: unable to access 'https://github.com/team/repo.git/': The requested URL returned error: 403",
      ].join('\n'),
    )
    expect(gitError({ code: 1, stdout: '', stderr: 'hint: only a hint' }, 'fallback').message).toBe(
      'fallback',
    )
  })

  it('keeps the end of a hook’s output, where the reason stands', () => {
    const steps = Array.from({ length: 300 }, (_, at) => `[STARTED] Step ${at}`)
    const message = gitError(
      {
        code: 1,
        stdout: 'On branch main\n',
        stderr: [
          ...steps,
          '\u001b[31mapp.ts:3 error Unexpected var\u001b[39m',
          'husky: failed',
        ].join('\r\n'),
      },
      'fallback',
    ).message
    expect(message.split('\n')).toHaveLength(21)
    expect(message.startsWith('…\n[STARTED] Step 282\n')).toBe(true)
    expect(message.endsWith('\napp.ts:3 error Unexpected var\nhusky: failed')).toBe(true)
  })

  it('leaves out a push’s progress, and keeps the end of very long lines’ output', () => {
    const stderr = [
      'Enumerating objects: 5, done.',
      'Counting objects:  20% (1/5)\rCounting objects: 100% (5/5), done.',
      'Delta compression using up to 8 threads',
      'Writing objects: 100% (3/3), 300 bytes | 300.00 KiB/s, done.',
      'Total 3 (delta 0), reused 0 (delta 0), pack-reused 0',
      'remote: Resolving deltas: 100% (1/1), done.',
      'remote: error: File big.bin is 120.00 MB; this exceeds the file size limit',
      ' ! [remote rejected] main -> main (pre-receive hook declined)',
    ].join('\n')
    expect(gitError({ code: 1, stdout: '', stderr }, 'fallback').message).toBe(
      [
        'remote: error: File big.bin is 120.00 MB; this exceeds the file size limit',
        '! [remote rejected] main -> main (pre-receive hook declined)',
      ].join('\n'),
    )
    const long = `${'x'.repeat(5000)}\n${'y'.repeat(1500)}\nthe reason`
    expect(gitError({ code: 1, stdout: '', stderr: long }, 'fallback').message).toBe(
      `…\n${'y'.repeat(1500)}\nthe reason`,
    )
  })
})

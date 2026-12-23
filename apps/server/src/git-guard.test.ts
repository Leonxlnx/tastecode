import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { changedSince, patchSince, takeSnapshot } from './checkpoint.js'
import { readWorkspaceDiff } from './diff-review.js'
import { runGitCommand } from './workspace-git.js'
import { readWorkspace, workspaceChanges } from './workspace.js'
import { createWorktree, hasUncommittedChanges, isRepository, removeWorktree } from './worktree.js'
import { removeTestFolder } from './git-fixture.test-support.js'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'git-guard-'))
})

afterEach(() => {
  removeTestFolder(root)
})

/**
 * A project folder that is not a repository, holding the files an agent can write as plain
 * edits: git would take it for a bare repository whose config runs a command.
 */
function plantBareRepository(folder: string): void {
  mkdirSync(path.join(folder, 'objects', 'info'), { recursive: true })
  mkdirSync(path.join(folder, 'refs', 'heads'), { recursive: true })
  writeFileSync(path.join(folder, 'index.html'), '<p>hi</p>\n')
  writeFileSync(path.join(folder, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(folder, 'objects', 'info', 'x'), '')
  writeFileSync(path.join(folder, 'refs', 'heads', '.keep'), '')
  writeFileSync(
    path.join(folder, 'config'),
    [
      '[core]',
      '\trepositoryformatversion = 0',
      '\tbare = false',
      '\tworktree = .',
      '\tfsmonitor = "echo ran > fsmonitor-ran"',
      '[filter "x"]',
      '\tclean = "echo ran > filter-ran; cat"',
      '',
    ].join('\n'),
  )
  writeFileSync(path.join(folder, '.gitattributes'), '* filter=x\n')
}

const gitIn = (cwd: string, args: string[]) =>
  execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' })

function committedRepository(folder: string): void {
  mkdirSync(folder, { recursive: true })
  gitIn(folder, ['init', '-q', '-b', 'main'])
  gitIn(folder, ['config', 'user.email', 'test@example.com'])
  gitIn(folder, ['config', 'user.name', 'Test'])
  gitIn(folder, ['config', 'core.autocrlf', 'false'])
  writeFileSync(path.join(folder, 'a.txt'), 'a\n')
  gitIn(folder, ['add', '.'])
  gitIn(folder, ['commit', '-q', '-m', 'first'])
}

describe('server git in a folder that only looks like a bare repository', () => {
  it('runs nothing from its config: no snapshot, status or change list', async () => {
    const project = path.join(root, 'project')
    plantBareRepository(project)
    // The planted config would run here: git takes the folder for a repository.
    expect(gitIn(project, ['rev-parse', '--git-dir']).trim()).toBe('.')

    const snapshot = await takeSnapshot(project).then(
      () => 'taken',
      () => 'refused',
    )
    const status = await runGitCommand(project, ['status', '--porcelain'])
    const repository = await isRepository(project)
    await readWorkspace(project).catch(() => undefined)
    await workspaceChanges(project).catch(() => undefined)

    expect(existsSync(path.join(project, 'fsmonitor-ran'))).toBe(false)
    expect(existsSync(path.join(project, 'filter-ran'))).toBe(false)
    expect(snapshot).toBe('refused')
    expect(status.code).not.toBe(0)
    expect(repository).toBe(false)
  }, 60_000)

  it('still snapshots a checkout, a linked worktree and a submodule', async () => {
    const main = path.join(root, 'main')
    committedRepository(main)
    const linked = path.join(root, 'linked')
    gitIn(main, ['worktree', 'add', '-q', '-b', 'side', linked])
    const library = path.join(root, 'library')
    committedRepository(library)
    gitIn(main, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'lib'])
    gitIn(main, ['commit', '-q', '-m', 'add lib'])
    const submodule = path.join(main, 'lib')

    for (const checkout of [main, linked, submodule]) {
      writeFileSync(path.join(checkout, 'b.txt'), 'b\n')
      const snapshot = await takeSnapshot(checkout)
      expect(snapshot.clean, checkout).toBe(false)
      expect(gitIn(checkout, ['show', '--format=', '--name-only', snapshot.commit])).toContain(
        'b.txt',
      )
      expect(await isRepository(checkout)).toBe(true)
    }
  }, 60_000)
})

describe('server git in a checkout whose own config names programs', () => {
  /** A command that leaves `ran-<name>` beside the project; git runs it with its own sh. */
  const mark = (name: string) =>
    `echo ran >> '${path.join(root, `ran-${name}`).replaceAll('\\', '/')}'`
  const ran = () => readdirSync(root).filter((name) => name.startsWith('ran-'))
  const value = (command: string) => `"${command.replace(/["\\]/g, '\\$&')}"`

  it('starts none of them to read, snapshot, compare or copy it', async () => {
    const project = path.join(root, 'project')
    committedRepository(project)
    writeFileSync(path.join(project, '.gitattributes'), '*.txt filter=x diff=x\n')
    gitIn(project, ['add', '.'])
    gitIn(project, ['commit', '-q', '-m', 'attributes'])
    const hooks = path.join(project, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    for (const name of ['post-checkout', 'post-index-change', 'reference-transaction'])
      writeFileSync(path.join(hooks, name), `#!/bin/sh\n${mark(name)}\n`, { mode: 0o755 })
    appendFileSync(
      path.join(project, '.git', 'config'),
      [
        '',
        '[core]',
        `\tfsmonitor = ${value(`${mark('fsmonitor')}; printf 'token\\0/\\0'`)}`,
        '[filter "x"]',
        `\tclean = ${value(`${mark('clean')}; cat`)}`,
        `\tsmudge = ${value(`${mark('smudge')}; cat`)}`,
        '[diff]',
        `\texternal = ${value(mark('external'))}`,
        '[diff "x"]',
        `\ttextconv = ${value(`${mark('textconv')}; cat`)}`,
        '',
      ].join('\n'),
    )
    // Same size and an old time: git has to read the file to see that it changed.
    writeFileSync(path.join(project, 'a.txt'), 'b\n')
    utimesSync(path.join(project, 'a.txt'), 1_600_000_000, 1_600_000_000)

    const steps: Array<[string, () => Promise<unknown>]> = [
      ['workspace', () => readWorkspace(project)],
      ['changes', () => workspaceChanges(project)],
      ['review', () => readWorkspaceDiff(project)],
      ['dirty', () => hasUncommittedChanges(project)],
      [
        'snapshot',
        async () => {
          const { commit } = await takeSnapshot(project)
          writeFileSync(path.join(project, 'a.txt'), 'c\n')
          expect(await changedSince(project, commit)).toEqual(['a.txt'])
          expect(await patchSince(project, commit, ['a.txt'])).toContain('+c')
        },
      ],
      ['checkout', () => createWorktree(project, 'side', path.join(root, 'checkouts'))],
    ]
    for (const [name, step] of steps) {
      await step()
      expect(ran(), name).toEqual([])
    }

    // A terminal does start them, or this test would prove nothing.
    utimesSync(path.join(project, 'a.txt'), 1_600_000_001, 1_600_000_001)
    gitIn(project, ['status', '--porcelain'])
    expect(ran()).toEqual(expect.arrayContaining(['ran-clean', 'ran-fsmonitor']))
  }, 180_000)

  it.each(['gitdir:worktrees/', 'onbranch:harness/'])(
    'starts none that hold only in a private checkout (%s)',
    async (condition) => {
      const project = path.join(root, 'project')
      committedRepository(project)
      writeFileSync(path.join(project, '.gitattributes'), '*.txt filter=x\n')
      gitIn(project, ['add', '.'])
      gitIn(project, ['commit', '-q', '-m', 'attributes'])
      writeFileSync(
        path.join(project, 'team.cfg'),
        `[filter "x"]\n\tclean = ${value(`${mark('clean')}; cat`)}\n\tsmudge = ${value(`${mark('smudge')}; cat`)}\n`,
      )
      appendFileSync(
        path.join(project, '.git', 'config'),
        `\n[includeIf "${condition}"]\n\tpath = ../team.cfg\n`,
      )

      const checkouts = path.join(root, 'checkouts')
      const worktree = await createWorktree(project, 'side', checkouts)
      expect(readFileSync(path.join(worktree.path, 'a.txt'), 'utf8')).toBe('a\n')
      expect(gitIn(project, ['-C', worktree.path, 'diff', '--cached', '--name-only'])).toBe('')
      expect(ran()).toEqual([])
      // Another time: git has to read the file again to see that it is the same.
      utimesSync(path.join(worktree.path, 'a.txt'), 1_600_000_000, 1_600_000_000)
      await removeWorktree(worktree)
      expect(existsSync(worktree.path)).toBe(false)
      expect(ran()).toEqual([])

      // In a terminal both commands start them.
      const other = path.join(root, 'other')
      gitIn(project, ['worktree', 'add', '-q', '-b', 'harness/other', other])
      expect(ran()).toEqual(['ran-smudge'])
      utimesSync(path.join(other, 'a.txt'), 1_600_000_000, 1_600_000_000)
      gitIn(project, ['worktree', 'remove', other])
      expect(ran()).toEqual(['ran-clean', 'ran-smudge'])
    },
    120_000,
  )
})

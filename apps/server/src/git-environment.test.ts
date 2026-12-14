import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { takeSnapshot } from './checkpoint.js'
import { runGitCommand } from './workspace-git.js'
import { readWorkspace, workspaceChanges } from './workspace.js'
import { isRepository } from './worktree.js'
import { gitEnvironment } from './git-environment.js'
import { removeTestFolder } from './git-fixture.test-support.js'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'git-environment-'))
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

describe('gitEnvironment', () => {
  it('adds safe.bareRepository=explicit after the config entries already set', () => {
    const before = { ...process.env }
    try {
      process.env['GIT_CONFIG_COUNT'] = '1'
      process.env['GIT_CONFIG_KEY_0'] = 'core.quotePath'
      process.env['GIT_CONFIG_VALUE_0'] = 'false'
      const env = gitEnvironment({ LC_ALL: 'C' })
      expect(env['GIT_CONFIG_COUNT']).toBe('2')
      expect(env['GIT_CONFIG_KEY_0']).toBe('core.quotePath')
      expect(env['GIT_CONFIG_KEY_1']).toBe('safe.bareRepository')
      expect(env['GIT_CONFIG_VALUE_1']).toBe('explicit')
      expect(env['LC_ALL']).toBe('C')
      delete process.env['GIT_CONFIG_COUNT']
      expect(gitEnvironment()['GIT_CONFIG_KEY_0']).toBe('safe.bareRepository')
      expect(process.env['GIT_CONFIG_COUNT']).toBeUndefined()
    } finally {
      for (const key of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'])
        if (before[key] === undefined) delete process.env[key]
        else process.env[key] = before[key]
    }
  })
})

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

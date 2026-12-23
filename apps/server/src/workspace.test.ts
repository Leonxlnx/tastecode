import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  listWorkspaceBranches,
  readWorkspace,
  switchWorkspaceBranch,
  workspaceChanges,
} from './workspace.js'
import { hasUncommittedChanges } from './worktree.js'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function repository(): string {
  const repo = mkdtempSync(path.join(tmpdir(), 'harness-workspace-'))
  git(repo, 'init', '--initial-branch=main')
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'config', 'user.name', 'Test')
  writeFileSync(path.join(repo, 'file.txt'), 'main\n')
  git(repo, 'add', 'file.txt')
  git(repo, 'commit', '-m', 'initial')
  git(repo, 'branch', 'feature/shelf')
  return repo
}

describe('workspace branches', () => {
  it('lists local branches with the current branch first', async () => {
    const repo = repository()
    expect(await listWorkspaceBranches(repo)).toEqual(['main', 'feature/shelf'])
  })

  it('switches to a known local branch and reports the new workspace', async () => {
    const repo = repository()
    expect(await switchWorkspaceBranch(repo, 'feature/shelf')).toEqual({
      branch: 'feature/shelf',
      added: 0,
      removed: 0,
      dirtyFiles: 0,
    })
    expect((await readWorkspace(repo)).branch).toBe('feature/shelf')
  })

  it('lists and switches to a branch that shares its name with a tag', async () => {
    const repo = repository()
    git(repo, 'branch', 'release')
    git(repo, 'tag', 'release')
    expect(await listWorkspaceBranches(repo)).toEqual(['main', 'feature/shelf', 'release'])
    expect((await switchWorkspaceBranch(repo, 'release')).branch).toBe('release')
    expect(await listWorkspaceBranches(repo)).toEqual(['release', 'feature/shelf', 'main'])
  })

  it('switches to a branch whose name reads like a git option', async () => {
    const repo = repository()
    git(repo, 'update-ref', 'refs/heads/--orphan=evil', 'HEAD')
    expect((await switchWorkspaceBranch(repo, '--orphan=evil')).branch).toBe('--orphan=evil')
    expect(git(repo, 'ls-files')).toBe('file.txt')
    expect(git(repo, 'branch', '--list', 'evil')).toBe('')
  })

  it('rejects revisions that are not local branch names', async () => {
    const repo = repository()
    await expect(switchWorkspaceBranch(repo, 'HEAD~1')).rejects.toThrow('unknown local branch')
  })
})

describe('workspace changes', () => {
  it('lists what git reports as changed, with each status and path intact', async () => {
    const repo = repository()
    writeFileSync(path.join(repo, 'second.txt'), 'two\n')
    git(repo, 'add', 'second.txt')
    git(repo, 'commit', '-m', 'second')
    // An unstaged change reads " M": its leading space must not shift the path.
    writeFileSync(path.join(repo, 'file.txt'), 'changed\n')
    renameSync(path.join(repo, 'second.txt'), path.join(repo, 'renamed.txt'))
    git(repo, 'add', '-A', 'second.txt', 'renamed.txt')
    writeFileSync(path.join(repo, 'new file.md'), 'new\n')

    expect(await workspaceChanges(repo)).toEqual({
      branch: 'main',
      changes: ['M file.txt', 'R renamed.txt <- second.txt', '?? new file.md'],
      more: 0,
    })
    expect(await workspaceChanges(repo, 1)).toEqual({
      branch: 'main',
      changes: ['M file.txt'],
      more: 2,
    })
  })

  it('leaves out a submodule the repository says to ignore', async () => {
    const repo = repository()
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repository(), 'lib')
    git(repo, 'commit', '-m', 'library')
    writeFileSync(path.join(repo, 'lib', 'file.txt'), 'built\n')
    expect((await workspaceChanges(repo))?.changes).toEqual(['M lib'])
    git(repo, 'config', '-f', '.gitmodules', 'submodule.lib.ignore', 'dirty')
    git(repo, 'commit', '-a', '-m', 'ignore')
    expect(await workspaceChanges(repo)).toEqual({ branch: 'main', changes: [], more: 0 })
    // It still counts as work to lose, which is what deleting a checkout asks about.
    expect(await hasUncommittedChanges(repo)).toBe(true)
  })

  it('reads the branch from the status line, whatever follows it', async () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'harness-unborn-'))
    git(empty, 'init', '--initial-branch=feature/first')
    expect(await workspaceChanges(empty)).toEqual({
      branch: 'feature/first',
      changes: [],
      more: 0,
    })

    const repo = repository()
    const upstream = mkdtempSync(path.join(tmpdir(), 'harness-upstream-'))
    git(upstream, 'init', '--bare')
    git(repo, 'remote', 'add', 'origin', upstream)
    git(repo, 'push', '--quiet', '--set-upstream', 'origin', 'main')
    writeFileSync(path.join(repo, 'ahead.txt'), 'ahead\n')
    git(repo, 'add', 'ahead.txt')
    git(repo, 'commit', '-m', 'ahead')
    // A file named like the branch line is still a change.
    writeFileSync(path.join(repo, '## main'), 'not a branch\n')
    expect(await workspaceChanges(repo)).toEqual({
      branch: 'main',
      changes: ['?? ## main'],
      more: 0,
    })

    git(repo, 'switch', '--quiet', '--detach', 'HEAD')
    expect(await workspaceChanges(repo)).toEqual({ changes: ['?? ## main'], more: 0 })
  })

  it('says nothing for a folder that is no repository', async () => {
    expect(await workspaceChanges(mkdtempSync(path.join(tmpdir(), 'harness-plain-')))).toBe(
      undefined,
    )
  })
})

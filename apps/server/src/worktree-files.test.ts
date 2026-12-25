import { execFileSync } from 'node:child_process'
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorktree, type Worktree } from './worktree.js'
import { copyLocalFiles, dropLocalCopies, localFiles } from './worktree-files.js'

/** Against a real repository: what counts is what git itself calls ignored. */
let base: string
let repo: string

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, windowsHide: true }).toString()
const write = (file: string, text: string, root = repo) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}
const commit = () => {
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'change')
}
const checkout = (): Promise<Worktree> => createWorktree(repo, 'test-1', path.join(base, 'trees'))

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'harness-local-'))
  repo = path.join(base, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { windowsHide: true })
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'config', 'user.name', 'Test')
  write('.gitignore', '.env*\n!.env.example\nnode_modules/\nlocal/\n')
  write('.env.example', 'KEY=\n')
  write('apps/web/index.ts', 'export {}\n')
  commit()
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('copyLocalFiles', () => {
  it('brings the env files git ignores, also of a folder inside, and nothing else', async () => {
    write('.env', 'KEY=1\n')
    write('apps/web/.env.local', 'KEY=2\n')
    write('node_modules/pkg/.env', 'KEY=3\n')
    write('local/notes.txt', 'mine\n')
    write('draft.ts', 'not ignored\n')
    const worktree = await checkout()

    expect(await copyLocalFiles(worktree)).toEqual(['.env', 'apps/web/.env.local'])
    expect(readFileSync(path.join(worktree.path, '.env'), 'utf8')).toBe('KEY=1\n')
    expect(existsSync(path.join(worktree.path, 'node_modules'))).toBe(false)
    expect(existsSync(path.join(worktree.path, 'draft.ts'))).toBe(false)
    expect(git(worktree.path, 'status', '--porcelain')).toBe('')
  })

  it('works from a project that is a folder of its repository', async () => {
    write('.env', 'KEY=1\n')
    const worktree = await createWorktree(
      path.join(repo, 'apps', 'web'),
      'test-2',
      path.join(base, 'trees'),
    )
    expect(await copyLocalFiles(worktree)).toEqual(['.env'])
  })

  it('brings what .worktreeinclude names, but only of what git ignores', async () => {
    write('.worktreeinclude', '# local settings\nlocal/*.txt\ndraft.ts\n')
    write('local/notes.txt', 'mine\n')
    write('local/big.bin', 'other\n')
    write('draft.ts', 'not ignored\n')
    const worktree = await checkout()

    expect(await copyLocalFiles(worktree)).toEqual(['local/notes.txt'])
  })

  it('leaves a file out that the branch of the checkout would commit', async () => {
    write('.env', 'KEY=1\n')
    git(repo, 'branch', 'older')
    git(repo, 'switch', '-q', 'older')
    write('.gitignore', 'node_modules/\n')
    git(repo, 'commit', '-q', '-am', 'other rules')
    git(repo, 'switch', '-q', 'main')
    const worktree = await createWorktree(repo, 'test-3', path.join(base, 'trees'), 'older')

    expect(await copyLocalFiles(worktree)).toEqual([])
    expect(existsSync(path.join(worktree.path, '.env'))).toBe(false)
  })

  it('never replaces a file of the checkout or follows a link out of the project', async () => {
    write('.env', 'KEY=1\n')
    const outside = path.join(base, 'outside')
    write('.env.local', 'secret\n', outside)
    // A folder link needs no rights on Windows.
    symlinkSync(outside, path.join(repo, 'local'), 'junction')
    // One git doesn't ignore as a whole: it lists the files behind it.
    symlinkSync(outside, path.join(repo, 'shared'), 'junction')
    write('.worktreeinclude', 'local/\nshared/\n')
    const worktree = await checkout()
    write('.env', 'KEY=own\n', worktree.path)

    expect(await copyLocalFiles(worktree)).toEqual([])
    expect(readFileSync(path.join(worktree.path, '.env'), 'utf8')).toBe('KEY=own\n')
    expect(existsSync(path.join(worktree.path, 'local'))).toBe(false)
    expect(existsSync(path.join(worktree.path, 'shared'))).toBe(false)
  })
})

describe('dropLocalCopies', () => {
  it('takes out only copies that are still the same', async () => {
    write('.env', 'KEY=1\n')
    write('.env.local', 'KEY=2\n')
    const worktree = await checkout()
    await copyLocalFiles(worktree)
    write('.env.local', 'KEY=changed\n', worktree.path)

    expect(await dropLocalCopies(worktree)).toEqual(['.env'])
    expect(existsSync(path.join(worktree.path, '.env'))).toBe(false)
    expect(readFileSync(path.join(worktree.path, '.env.local'), 'utf8')).toBe('KEY=changed\n')
    expect(await localFiles(repo)).toEqual(['.env', '.env.local'])
  })

  it('leaves the project its own file where the checkout has a link to its folder', async () => {
    write('.gitignore', 'local\n')
    commit()
    write('.worktreeinclude', 'local/\n')
    write('local/notes.db', 'the only one\n')
    const worktree = await checkout()
    // What an agent makes instead of a copy of a large folder.
    symlinkSync(path.join(repo, 'local'), path.join(worktree.path, 'local'), 'junction')

    expect(await dropLocalCopies(worktree)).toEqual([])
    expect(readFileSync(path.join(repo, 'local', 'notes.db'), 'utf8')).toBe('the only one\n')
  })
})

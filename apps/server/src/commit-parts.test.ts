import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commitParts } from './commit-parts.js'
import { readWorkspaceDiff } from './diff-review.js'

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

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' })

const LINES = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`)
/** The file with some of its lines changed, by their number; more than one line adds some. */
const text = (changed: Record<number, string> = {}) =>
  `${LINES.map((line, i) => changed[i + 1] ?? line).join('\n')}\n`

async function checkout(): Promise<string> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'harness-commit-parts-'))
  temporary.push(work)
  // Never discover a repository above the temporary folder.
  vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(work))
  git(work, 'init', '-q', '-b', 'main')
  for (const [name, value] of [
    ['user.email', 'test@example.com'],
    ['user.name', 'Test'],
    ['commit.gpgsign', 'false'],
    ['core.autocrlf', 'false'],
    ['core.hooksPath', path.join(work, 'no-hooks')],
  ])
    git(work, 'config', name!, value!)
  await writeFile(path.join(work, 'one.txt'), text())
  await writeFile(path.join(work, 'other.txt'), 'other\n')
  await writeFile(path.join(work, 'staged.txt'), 'staged\n')
  git(work, 'add', '--all')
  git(work, 'commit', '-q', '-m', 'first')
  return work
}

/** The ids of a changed file's hunks, from the top of the file. */
const hunksOf = async (work: string, name: string) =>
  (await readWorkspaceDiff(work)).files
    .find((file) => file.path === name)!
    .hunks.map((hunk) => hunk.id)

const committed = (work: string, name: string) => git(work, 'show', `HEAD:${name}`)
const failure = (run: Promise<unknown>) =>
  run.then(
    () => 'committed',
    (error: unknown) => (error as Error).message,
  )

describe('committing part of a file', () => {
  it('takes the chosen hunks to their own lines and leaves the rest on disk and unstaged', async () => {
    const work = await checkout()
    const now = text({ 5: 'five\nmore\nlines', 30: 'thirty', 50: 'fifty' })
    await writeFile(path.join(work, 'one.txt'), now)
    await writeFile(path.join(work, 'other.txt'), 'changed\n')
    await writeFile(path.join(work, 'new.txt'), 'new\n')
    await writeFile(path.join(work, 'staged.txt'), 'staged too\n')
    git(work, 'add', 'staged.txt')
    const [first] = await hunksOf(work, 'one.txt')

    const made = await commitParts(work, {
      message: 'fix: some of it',
      files: ['one.txt', 'new.txt'],
      without: [{ path: 'one.txt', hunks: [first!] }],
    })

    expect(made).toEqual({ commit: git(work, 'rev-parse', 'HEAD').trim(), branch: 'main' })
    expect(committed(work, 'one.txt')).toBe(text({ 30: 'thirty', 50: 'fifty' }))
    expect(committed(work, 'new.txt')).toBe('new\n')
    expect(committed(work, 'other.txt')).toBe('other\n')
    expect(await readFile(path.join(work, 'one.txt'), 'utf8')).toBe(now)
    expect(git(work, 'status', '--porcelain').trimEnd().split('\n')).toEqual([
      ' M one.txt',
      ' M other.txt',
      'M  staged.txt',
    ])
    // What stayed behind is still one change, and can be committed next.
    expect(await hunksOf(work, 'one.txt')).toHaveLength(1)
  })

  it('takes the right copy of lines that stand in the file twice', async () => {
    const work = await checkout()
    const twice = (a: string, b: string) => {
      const block = (word: string) => ['{', '  a', '  b', '  c', `  ${word}`, '  d', '  e', '}']
      return `${[...block('x'), ...block(a), ...block(b), ...block('x')].join('\n')}\n`
    }
    await writeFile(path.join(work, 'one.txt'), twice('x', 'x'))
    git(work, 'commit', '-q', '-a', '-m', 'twice')
    await writeFile(path.join(work, 'one.txt'), twice('x\n  y\n  z\n  w', 'q'))
    const hunks = await hunksOf(work, 'one.txt')
    expect(hunks).toHaveLength(2)

    await commitParts(work, {
      message: 'the second',
      files: ['one.txt'],
      without: [{ path: 'one.txt', hunks: [hunks[0]!] }],
    })

    expect(committed(work, 'one.txt')).toBe(twice('x', 'q'))
  })

  it('commits nothing when a hunk changed in the meantime, or while a merge is open', async () => {
    const work = await checkout()
    await writeFile(path.join(work, 'one.txt'), text({ 5: 'five', 50: 'fifty' }))
    const [first] = await hunksOf(work, 'one.txt')
    const request = {
      message: 'x',
      files: ['one.txt'],
      without: [{ path: 'one.txt', hunks: [first!] }],
    }
    const head = git(work, 'rev-parse', 'HEAD')
    await writeFile(path.join(work, 'one.txt'), text({ 5: 'cinq', 50: 'fifty' }))
    expect(await failure(commitParts(work, request))).toBe(
      'Some of these files changed in the meantime. Look at them, then commit again.',
    )
    await writeFile(path.join(work, 'one.txt'), text({ 5: 'five', 50: 'fifty' }))
    await writeFile(path.join(work, '.git', 'MERGE_HEAD'), head)
    expect(await failure(commitParts(work, request))).toBe(
      'A merge is committed whole. Choose every file, then commit again.',
    )
    expect(git(work, 'rev-parse', 'HEAD')).toBe(head)
  })
}, 120_000)

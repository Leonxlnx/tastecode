import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Git from '@harness/proc/git'
import { releaseCheckpoints, retainCheckpoints, takeSnapshot } from './checkpoint.js'

/** The git commands the code under test ran. */
const ran = vi.hoisted(() => [] as string[])

vi.mock('@harness/proc/git', async (importActual) => {
  const actual = await importActual<typeof Git>()
  return {
    ...actual,
    runGit: (args: readonly string[], options: Git.GitOptions) => {
      ran.push(args[0]!)
      return actual.runGit(args, options)
    },
  }
})

const OLD = 1_600_000_000
let repo: string

const git = (args: string[], options: { input?: string; date?: number } = {}) =>
  execFileSync('git', args, {
    cwd: repo,
    windowsHide: true,
    encoding: 'utf8',
    input: options.input,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...(options.date ? { GIT_COMMITTER_DATE: `${options.date} +0000` } : {}),
    },
  }).trim()
const refs = () => git(['for-each-ref', '--format=%(refname)', 'refs/harness/']).split('\n')
const saved = (commit: string) => `refs/harness/checkpoints/data/${commit}`
const snapshot = (commit: string) => `refs/harness/snapshots/${commit}`

let first: string
/** A commit no branch holds, as a snapshot of changed files is. */
const loose = (name: string, date?: number) =>
  git(['commit-tree', `${first}^{tree}`, '-m', name], date ? { date } : {})

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'harness-refs-'))
  git(['init', '-q', '-b', 'main'])
  git(['config', 'core.autocrlf', 'false'])
  writeFileSync(path.join(repo, 'a.txt'), 'one\n')
  git(['add', '.'])
  git(['commit', '-q', '-m', 'first'])
  first = git(['rev-parse', 'HEAD'])
  ran.length = 0
})
afterEach(() => rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

it('protects the commits that are there when a repository lost others, in few git runs', async () => {
  const there = ['one', 'two', 'three'].map((name) => loose(name))
  const lost = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(40))
  const commits = new Set([lost[0]!, ...there, ...lost.slice(1)])

  expect(await retainCheckpoints(repo, 'data', commits)).toBe(4)
  expect(refs().sort()).toEqual(there.map(saved).sort())
  expect(ran).toEqual(['for-each-ref', 'cat-file', 'update-ref'])

  // Every later start finds them protected, and does not ask for each lost one again.
  ran.length = 0
  expect(await retainCheckpoints(repo, 'data', commits)).toBe(4)
  expect(ran).toEqual(['for-each-ref', 'cat-file'])
}, 60_000)

it('drops the diff-only snapshots of earlier runs and keeps recent ones', async () => {
  const [old, checkpoint, recent] = [loose('old', OLD), loose('kept', OLD), loose('recent')]
  for (const commit of [old, checkpoint, recent]) git(['update-ref', snapshot(commit), commit])
  // This run's own: it is dropped by the run itself, however old the commit is.
  git(['commit', '-q', '--amend', '--no-edit'], { date: OLD })
  const own = (await takeSnapshot(repo)).commit

  await retainCheckpoints(repo, 'data', new Set([checkpoint]))
  expect(refs().sort()).toEqual([saved(checkpoint), snapshot(recent), snapshot(own)].sort())
}, 60_000)

it('does its work around a ref whose commit the disk lost, and drops that ref', async () => {
  const [lostCheckpoint, lostSnapshot] = [loose('lost'), loose('lost snapshot')]
  const [old, unprotected] = [loose('old', OLD), loose('unprotected')]
  git(['update-ref', saved(lostCheckpoint), lostCheckpoint])
  for (const commit of [lostSnapshot, old]) git(['update-ref', snapshot(commit), commit])
  // The right name, and the lost commit behind it.
  const stale = loose('stale')
  git(['update-ref', saved(stale), lostCheckpoint])
  // Another data folder's refs are its own to look after.
  const other = `refs/harness/checkpoints/other/${lostCheckpoint}`
  git(['update-ref', other, lostCheckpoint])
  for (const commit of [lostCheckpoint, lostSnapshot])
    rmSync(path.join(repo, '.git', 'objects', commit.slice(0, 2), commit.slice(2)), { force: true })

  const commits = new Set([lostCheckpoint, unprotected, stale])
  expect(await retainCheckpoints(repo, 'data', commits)).toBe(1)
  expect(refs().sort()).toEqual([other, saved(unprotected), saved(stale)].sort())
  expect(git(['rev-parse', saved(stale)])).toBe(stale)
}, 60_000)

it('protects the others when the file of one ref is empty, which git cannot repair', async () => {
  const [broken, unprotected, old] = [loose('broken'), loose('unprotected'), loose('old', OLD)]
  git(['update-ref', saved(broken), broken])
  git(['update-ref', snapshot(old), old])
  writeFileSync(path.join(repo, '.git', ...saved(broken).split('/')), '')

  expect(await retainCheckpoints(repo, 'data', new Set([broken, unprotected]))).toBe(0)
  expect(refs()).toEqual([saved(unprotected)])
}, 60_000)

it('releases every ref of a commit, and only of those named', async () => {
  const [gone, kept] = [loose('gone'), loose('kept')]
  for (const commit of [gone, kept]) {
    git(['update-ref', saved(commit), commit])
    git(['update-ref', snapshot(commit), commit])
  }
  // The same commit saved by another data folder is not this one's to drop.
  const other = `refs/harness/checkpoints/other/${gone}`
  git(['update-ref', other, gone])

  await releaseCheckpoints(repo, 'data', new Set([gone, 'f'.repeat(40)]))
  expect(refs().sort()).toEqual([other, saved(kept), snapshot(kept)].sort())
}, 60_000)

it('takes a snapshot where git refuses to change line endings', async () => {
  // Git's own defaults on Windows warn about each such file; this setting makes it an error.
  git(['config', 'core.autocrlf', 'true'])
  git(['config', 'core.safecrlf', 'true'])
  writeFileSync(path.join(repo, 'new.txt'), 'one\ntwo\n')
  const { commit } = await takeSnapshot(repo)
  expect(git(['ls-tree', '--name-only', commit]).split('\n')).toEqual(['a.txt', 'new.txt'])
}, 60_000)

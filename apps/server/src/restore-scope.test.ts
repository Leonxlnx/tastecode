import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkoutFiles,
  ownOnly,
  pathsInPatch,
  writtenPaths,
  type WriteEvent,
} from './restore-scope.js'

const change = (
  id: string,
  turnId: string,
  file: string | undefined,
  status: 'started' | 'completed' | 'failed' = 'completed',
  text?: string,
): WriteEvent => ({
  type: status === 'started' ? 'item.started' : 'item.completed',
  item: {
    id,
    turnId,
    type: 'file_change',
    status,
    ...(file ? { path: file } : {}),
    ...(text ? { text } : {}),
    createdAt: 0,
  },
})

describe('writtenPaths', () => {
  it('takes the files the agent said it wrote, and its turn diffs', () => {
    const diff = ['diff --git a/src/b.ts b/src/b.ts', '--- a/src/b.ts', '+++ b/src/b.ts'].join('\n')
    expect(
      writtenPaths([
        change('e1', 't1', '/work/app/a.ts'),
        change('e2', 't1', 'src/started.ts', 'started'),
        { type: 'diff.updated', turnId: 't1', diff },
      ]).sort(),
    ).toEqual(['/work/app/a.ts', 'src/b.ts', 'src/started.ts'])
  })

  it('leaves out a change that failed and a turn whose changes were undone', () => {
    expect(
      writtenPaths([
        change('e1', 't1', 'refused.ts', 'started'),
        change('e1', 't1', 'refused.ts', 'failed'),
        change('e2', 't2', 'undone.ts'),
        { type: 'diff.updated', turnId: 't2', diff: '--- a/undone.ts\n+++ b/undone.ts\n' },
        { type: 'diff.updated', turnId: 't2', diff: '' },
        change('e3', 't3', 'kept.ts'),
      ]),
    ).toEqual(['kept.ts'])
  })

  it('reads every file of a change that names several', () => {
    const text = [
      'diff --git a/one.ts b/one.ts',
      '--- a/one.ts',
      '+++ b/one.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git a/two.ts b/two.ts',
      '--- /dev/null',
      '+++ b/two.ts',
      '@@ -0,0 +1 @@',
      '+new',
    ].join('\n')
    expect(writtenPaths([change('e1', 't1', 'one.ts', 'completed', text)]).sort()).toEqual([
      'one.ts',
      'two.ts',
    ])
  })
})

describe('pathsInPatch', () => {
  it('does not take a removed line that reads like a header for a file', () => {
    const patch = [
      '--- a/query.sql',
      '+++ b/query.sql',
      '@@ -1,2 +1,1 @@',
      '--- a comment',
      ' select 1',
    ].join('\n')
    expect(pathsInPatch(patch)).toEqual(['query.sql'])
  })

  it('names both sides of a rename, quoted names and binary files', () => {
    const patch = [
      'diff --git a/old name.txt b/new name.txt',
      'similarity index 100%',
      'rename from old name.txt',
      'rename to new name.txt',
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
      '--- "a/caf\\303\\251.txt"',
      '+++ "b/caf\\303\\251.txt"',
      'diff --git a/logo.png b/logo.png',
      'Binary files a/logo.png and b/logo.png differ',
    ].join('\n')
    expect(pathsInPatch(patch).sort()).toEqual([
      'café.txt',
      'logo.png',
      'new name.txt',
      'old name.txt',
    ])
  })
})

describe('checkoutFiles', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'harness-restore-scope-'))
    mkdirSync(path.join(root, '.git'))
    mkdirSync(path.join(root, 'pkg'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('names files from the checkout root, whichever way the agent named them', () => {
    expect(
      checkoutFiles(root, [
        path.join(root, 'src', 'a.ts'),
        'b.ts',
        path.join('src', 'c.ts'),
      ]).sort(),
    ).toEqual(['b.ts', 'src/a.ts', 'src/c.ts'])
  })

  it('keeps a nested folder to its own files', () => {
    const folder = path.join(root, 'pkg')
    const files = checkoutFiles(folder, [
      path.join(folder, 'a.ts'),
      'b.ts',
      'pkg/c.ts',
      path.join(root, 'outside.ts'),
      path.join(os.tmpdir(), 'elsewhere.ts'),
    ])
    expect(files).toContain('pkg/a.ts')
    expect(files).toContain('pkg/b.ts')
    expect(files).toContain('pkg/c.ts')
    expect(files).not.toContain('outside.ts')
    expect(files.every((file) => file.startsWith('pkg/'))).toBe(true)
  })
})

describe('ownOnly', () => {
  it('keeps the changed files the chat wrote', () => {
    expect(ownOnly(['a.ts', 'b.ts', 'c.ts'], ['c.ts', 'a.ts', 'z.ts'])).toEqual(['a.ts', 'c.ts'])
  })
})

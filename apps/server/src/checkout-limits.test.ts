import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type * as Git from '@harness/proc/git'
import { switchWorkspaceBranch } from './workspace.js'
import { createWorktree, removeWorktree } from './worktree.js'

const limits = vi.hoisted(() => new Map<string, number | undefined>())

vi.mock('@harness/proc/git', async (importActual) => {
  const actual = await importActual<typeof Git>()
  return {
    ...actual,
    runGit: (args: readonly string[], options: Git.GitOptions) => {
      const command = /\b(?:worktree (?:add|remove)|reset|switch)\b/.exec(args.join(' '))?.[0]
      if (command) limits.set(command, options.timeoutMs)
      return actual.runGit(args, options)
    },
  }
})

// Ten seconds stopped a large repository between two branches: HEAD on one, files of both.
it('gives git minutes to write or delete a whole checkout', async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'harness-limits-'))
  const repo = path.join(base, 'repo')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: base,
      windowsHide: true,
    })
  try {
    git('init', '-q', '-b', 'main', repo)
    writeFileSync(path.join(repo, 'file.txt'), 'one\n')
    git('-C', repo, 'add', '.')
    git('-C', repo, 'commit', '-q', '-m', 'first')
    git('-C', repo, 'branch', 'next')

    await switchWorkspaceBranch(repo, 'next')
    await removeWorktree(await createWorktree(repo, 'thread-limits000001', path.join(base, 'w')))

    expect([...limits.keys()].sort()).toEqual([
      'reset',
      'switch',
      'worktree add',
      'worktree remove',
    ])
    for (const [command, limit] of limits) expect(limit, command).toBeGreaterThanOrEqual(5 * 60_000)
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 120_000)

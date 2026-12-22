import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runGit = vi.hoisted(() => vi.fn())
vi.mock('@harness/proc/git', () => ({ runGit }))

import { cloneProject, createProject } from './projects'

describe('a new project with git', () => {
  let parent: string
  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), 'edge-projects-'))
    runGit.mockReset()
  })
  afterEach(() => rmSync(parent, { recursive: true, force: true }))

  it('sets up the repository on main', async () => {
    runGit.mockResolvedValue({ stdout: '', stderr: '' })
    const made = await createProject(parent, 'shop', true)
    expect(made).toEqual({ path: join(parent, 'shop') })
    expect(runGit).toHaveBeenCalledExactlyOnceWith(['init', '-b', 'main'], {
      cwd: join(parent, 'shop'),
      timeoutMs: 10_000,
    })
  })

  // gaps LATER (G-03): without git the folder was made as a plain one and nothing said so.
  it('is still made without git, and says it has no repository', async () => {
    runGit.mockRejectedValue(
      Object.assign(new Error('git isn’t installed (not found on PATH)'), { code: 'ENOENT' }),
    )
    const made = await createProject(parent, 'shop', true)
    expect(made).toEqual({
      path: join(parent, 'shop'),
      note: 'Git isn’t installed, so shop was made without a repository.',
    })
    expect(existsSync(join(parent, 'shop'))).toBe(true)
    expect(runGit).toHaveBeenCalledOnce()
  })

  it('falls back to a plain init for an older git, and says nothing', async () => {
    runGit
      .mockRejectedValueOnce(Object.assign(new Error('unknown switch `b`'), { code: 129 }))
      .mockResolvedValue({ stdout: '', stderr: '' })
    expect(await createProject(parent, 'shop', true)).toEqual({ path: join(parent, 'shop') })
    expect(runGit).toHaveBeenLastCalledWith(['init'], {
      cwd: join(parent, 'shop'),
      timeoutMs: 10_000,
    })
  })

  it('runs no git for a plain folder', async () => {
    expect(await createProject(parent, 'shop', false)).toEqual({ path: join(parent, 'shop') })
    expect(runGit).not.toHaveBeenCalled()
  })
})

describe('a clone that fails', () => {
  let parent: string
  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), 'edge-clone-'))
    runGit.mockReset()
  })
  afterEach(() => rmSync(parent, { recursive: true, force: true }))

  it('says git’s fatal line, not the tail of its hint', async () => {
    runGit.mockRejectedValue(
      Object.assign(new Error('git failed'), {
        stderr: [
          "Cloning into 'repo'...",
          "fatal: 'https://example.invalid/repo.git' does not appear to be a git repository",
          'fatal: Could not read from remote repository.',
          '',
          'Please make sure you have the correct access rights',
          'and the repository exists.',
        ].join('\n'),
      }),
    )
    await expect(cloneProject(parent, 'https://example.invalid/repo.git')).resolves.toEqual({
      error: "'https://example.invalid/repo.git' does not appear to be a git repository",
    })
  })

  it('falls back to the last line when git printed no fatal line', async () => {
    runGit.mockRejectedValue(
      Object.assign(new Error('git failed'), { stderr: 'error: something odd\n' }),
    )
    await expect(cloneProject(parent, 'https://example.invalid/repo.git')).resolves.toEqual({
      error: 'error: something odd',
    })
  })
})

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runGit = vi.hoisted(() => vi.fn())
vi.mock('./git', () => ({ runGit }))

import { createProject } from './projects'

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
      timeout: 10_000,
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
      timeout: 10_000,
    })
  })

  it('runs no git for a plain folder', async () => {
    expect(await createProject(parent, 'shop', false)).toEqual({ path: join(parent, 'shop') })
    expect(runGit).not.toHaveBeenCalled()
  })
})

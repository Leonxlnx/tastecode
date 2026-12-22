import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runGit = vi.hoisted(() => vi.fn())
vi.mock('./git', () => ({ runGit }))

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

describe('a clone that is called off', () => {
  let parent: string
  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), 'edge-clone-'))
    runGit.mockReset()
  })
  afterEach(() => rmSync(parent, { recursive: true, force: true }))

  const half = (path: string) => {
    mkdirSync(join(path, '.git'), { recursive: true })
    writeFileSync(join(path, '.git', 'config'), '')
  }

  it('takes the half-made folder away once git has ended', async () => {
    const stop = new AbortController()
    const path = join(parent, 'repo')
    runGit.mockImplementation(
      (_args: string[], { signal }: { signal: AbortSignal }) =>
        new Promise((_done, fail) => {
          half(path)
          signal.addEventListener('abort', () => fail(new Error('ended')))
        }),
    )
    const cloning = cloneProject(parent, 'https://example.invalid/repo.git', undefined, stop.signal)
    expect(existsSync(path)).toBe(true)
    stop.abort()
    await expect(cloning).resolves.toEqual({ error: 'The clone was cancelled.' })
    expect(existsSync(path)).toBe(false)
    expect(existsSync(parent)).toBe(true)
  })

  it('takes a clone that was just done away too', async () => {
    const stop = new AbortController()
    const path = join(parent, 'repo')
    runGit.mockImplementation(async () => {
      half(path)
      stop.abort()
      return { stdout: '', stderr: '' }
    })
    await expect(
      cloneProject(parent, 'https://example.invalid/repo.git', undefined, stop.signal),
    ).resolves.toEqual({ error: 'The clone was cancelled.' })
    expect(existsSync(path)).toBe(false)
  })

  it('never touches a folder that was there before', async () => {
    const path = join(parent, 'repo')
    half(path)
    const stop = new AbortController()
    stop.abort()
    await expect(
      cloneProject(parent, 'https://example.invalid/repo.git', undefined, stop.signal),
    ).resolves.toEqual({ error: 'repo is already there.' })
    expect(existsSync(join(path, '.git', 'config'))).toBe(true)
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

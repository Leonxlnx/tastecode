import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runGit = vi.hoisted(() => vi.fn())
vi.mock('@harness/proc/git', () => ({ runGit }))

import { cloneProject, createProject } from './projects'

describe('a name for a new project', () => {
  it.each([
    ['Träume & Co: neu', 'A name can’t have a : in it.'],
    ['.hidden', 'A name can’t start with a dot or have slashes in it.'],
    ['a/b', 'A name can’t start with a dot or have slashes in it.'],
    ['a\\b', 'A name can’t start with a dot or have slashes in it.'],
  ])('%s is refused with the reason', async (name, error) => {
    expect(await createProject(tmpdir(), name, false)).toEqual({ error })
  })
})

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

  // The folder stayed, in no list, and making it again said it was already there.
  it('takes the folder away again when it is called off while git sets it up', async () => {
    const stop = new AbortController()
    const path = join(parent, 'shop')
    runGit.mockImplementation(
      (_args: string[], { signal }: { signal: AbortSignal }) =>
        new Promise((_done, fail) => {
          mkdirSync(join(path, '.git', 'refs'), { recursive: true })
          signal.addEventListener('abort', () => fail(new Error('ended')))
        }),
    )
    const making = createProject(parent, 'shop', true, stop.signal)
    await vi.waitFor(() => expect(existsSync(join(path, '.git', 'refs'))).toBe(true))
    stop.abort()
    await expect(making).resolves.toEqual({ error: 'The project was cancelled.' })
    expect(readdirSync(parent)).toEqual([])
    // Only the one that was called off: no second try with an older git's words.
    expect(runGit).toHaveBeenCalledOnce()
  })

  it('leaves a called-off folder there when something was put in it meanwhile', async () => {
    const stop = new AbortController()
    const path = join(parent, 'shop')
    runGit.mockImplementation(async () => {
      mkdirSync(join(path, '.git'))
      writeFileSync(join(path, 'notes.txt'), 'mine')
      stop.abort()
      return { stdout: '', stderr: '' }
    })
    await expect(createProject(parent, 'shop', true, stop.signal)).resolves.toEqual({
      error: 'The project was cancelled.',
    })
    expect(readdirSync(path)).toEqual(['notes.txt'])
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
    await vi.waitFor(() => expect(existsSync(join(path, '.git'))).toBe(true))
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

  // The first git's helper went on after the cancel; when it gave up, the folder of the
  // second clone was removed with the work in it.
  it('leaves a second clone made in the same place alone, however late the first one ends', async () => {
    const url = 'https://example.invalid/repo.git'
    const stop = new AbortController()
    const path = join(parent, 'repo')
    let giveUp = () => {}
    runGit.mockImplementationOnce(
      () => new Promise((_done, fail) => (giveUp = () => fail(new Error('ended')))),
    )
    const first = cloneProject(parent, url, undefined, stop.signal)
    await vi.waitFor(() => expect(runGit).toHaveBeenCalledOnce())
    stop.abort()

    // Its folder holds the place while its git may still write there.
    await expect(cloneProject(parent, url)).resolves.toEqual({ error: 'repo is already there.' })
    expect(runGit).toHaveBeenCalledOnce()

    // The folder went some other way, and the place was taken again.
    rmSync(path, { recursive: true })
    await new Promise((done) => setTimeout(done, 50))
    runGit.mockImplementationOnce(async () => {
      half(path)
      return { stdout: '', stderr: '' }
    })
    await expect(cloneProject(parent, url)).resolves.toEqual({ path })
    writeFileSync(join(path, 'my-work.txt'), 'work')
    giveUp()
    await expect(first).resolves.toEqual({ error: 'The clone was cancelled.' })
    expect(readdirSync(path).sort()).toEqual(['.git', 'my-work.txt'])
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

describe('a clone that gets nowhere', () => {
  let parent: string
  const url = 'https://example.invalid/repo.git'
  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), 'edge-clone-'))
    runGit.mockReset()
  })
  afterEach(() => rmSync(parent, { recursive: true, force: true }))

  // A fixed limit of ten minutes cut off a large repository that was still coming in.
  it('has no fixed limit, only one on how long git says nothing', async () => {
    runGit.mockResolvedValue({ stdout: '', stderr: '' })
    await expect(cloneProject(parent, url)).resolves.toEqual({ path: join(parent, 'repo') })
    expect(runGit).toHaveBeenCalledExactlyOnceWith(
      ['clone', '--progress', '--', url, join(parent, 'repo')],
      { cwd: parent, quietMs: 10 * 60_000 },
    )
  })

  // The half stayed, and trying again said it was already there.
  it('leaves nothing behind once it was stopped, so it can be tried again', async () => {
    const path = join(parent, 'repo')
    runGit.mockImplementationOnce(async () => {
      mkdirSync(join(path, '.git', 'objects'), { recursive: true })
      throw Object.assign(new Error('git clone printed nothing for 600 seconds'), {
        stderr: "Cloning into 'repo'...\nReceiving objects:  45% (9/20)\r",
        timedOut: true,
      })
    })
    await expect(cloneProject(parent, url)).resolves.toEqual({
      error: 'Git stopped answering, so the clone was ended. Try again.',
    })
    expect(readdirSync(parent)).toEqual([])
    runGit.mockResolvedValueOnce({ stdout: '', stderr: '' })
    await expect(cloneProject(parent, url)).resolves.toEqual({ path })
  })

  it('leaves alone what came to its place meanwhile', async () => {
    const path = join(parent, 'repo')
    runGit.mockImplementationOnce(async () => {
      rmSync(path, { recursive: true })
      await new Promise((done) => setTimeout(done, 50))
      mkdirSync(path)
      writeFileSync(join(path, 'my-work.txt'), 'work')
      throw Object.assign(new Error('git clone printed nothing'), { timedOut: true })
    })
    await cloneProject(parent, url)
    expect(readdirSync(path)).toEqual(['my-work.txt'])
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

  it('leaves no empty folder behind, so the same clone can be tried again', async () => {
    runGit.mockRejectedValue(Object.assign(new Error('git failed'), { stderr: 'fatal: no\n' }))
    const url = 'https://example.invalid/repo.git'
    await expect(cloneProject(parent, url)).resolves.toEqual({ error: 'no' })
    expect(readdirSync(parent)).toEqual([])
  })

  it('keeps what git kept of a clone it could not finish writing', async () => {
    const path = join(parent, 'repo')
    runGit.mockImplementation(async () => {
      mkdirSync(join(path, '.git'))
      throw Object.assign(new Error('git failed'), { stderr: 'fatal: unable to checkout\n' })
    })
    const url = 'https://example.invalid/repo.git'
    await expect(cloneProject(parent, url)).resolves.toEqual({ error: 'unable to checkout' })
    expect(readdirSync(path)).toEqual(['.git'])
  })

  it('says git’s reason, not how far it had come', async () => {
    const url = 'https://example.invalid/repo.git'
    const said = (...lines: string[]) =>
      runGit.mockRejectedValueOnce(
        Object.assign(new Error('git failed'), { stderr: lines.join('') }),
      )
    said(
      "Cloning into 'repo'...\n",
      'remote: Enumerating objects: 20, done.        \n',
      'Receiving objects:   5% (1/20)\rReceiving objects:  45% (9/20), 1.20 MiB | 2.00 MiB/s\r',
      'fatal: the remote end hung up unexpectedly\n',
    )
    await expect(cloneProject(parent, url)).resolves.toEqual({
      error: 'the remote end hung up unexpectedly',
    })
    said('error: something odd\n', 'Receiving objects:  45% (9/20)\r', 'Resolving deltas: 7\r')
    await expect(cloneProject(parent, url)).resolves.toEqual({ error: 'error: something odd' })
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

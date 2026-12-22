import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tool } from './tools'

type Done = (error: Error | null, stdout: string, stderr: string) => void
type Ran = { code: number | null; stdout: string; stderr: string }

const { execFile, killTree, locateCommand, spawnOwned, tools } = vi.hoisted(() => ({
  execFile: vi.fn<(file: string, args: string[], options: object, done: Done) => unknown>(),
  killTree: vi.fn<(child: unknown) => Promise<void>>(async () => {}),
  locateCommand: vi.fn<(name: string, env?: NodeJS.ProcessEnv) => Promise<string | undefined>>(),
  spawnOwned: vi.fn<(file: string, args: string[], options: object) => unknown>(),
  tools: {
    locate: vi.fn<(name: string) => Promise<Tool | null>>(),
    runTool: vi.fn<(tool: Tool, args: string[], options?: object) => Promise<Ran>>(),
    startTool: vi.fn(),
    stopTool: vi.fn(),
  },
}))

vi.mock('node:child_process', () => ({ execFile }))
vi.mock('@harness/proc/cli', () => ({ locateCommand }))
vi.mock('@harness/proc/kill', () => ({ killTree, spawnOwned }))
vi.mock('./tools', () => tools)

const { forgetGitForTests, gitFile, gitGuardEnvironment, guardedArgs, runGit } =
  await import('./git')
const { listAllFiles, readChanges, readPatch, startRepository } = await import('./panel')
const { cloneProject } = await import('./projects')
const { checkoutPullRequest } = await import('./github')

const answer = (_file: string, _args: string[], _options: object, done: Done) => {
  done(null, 'out\n', '')
}

/** A git that can be called off, as spawnOwned gives it. */
function ownedGit() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as string | null,
  })
  const end = (code: number | null) => {
    child.exitCode = code
    child.signalCode = code === null ? 'SIGTERM' : null
    child.emit('close', code, child.signalCode)
  }
  return { child, end }
}

const GIT = path.resolve('/tools/git/bin/git.exe')
const project = path.resolve('/work/opened')

beforeEach(() => {
  forgetGitForTests()
  execFile.mockReset()
  execFile.mockImplementation(answer)
  locateCommand.mockReset()
})

describe('host git', () => {
  it('starts git by the full path found on PATH, never by its bare name', async () => {
    locateCommand.mockResolvedValue(GIT)
    await expect(runGit(['status'], { cwd: project, timeout: 1000 })).resolves.toEqual({
      stdout: 'out\n',
      stderr: '',
    })
    expect(locateCommand).toHaveBeenCalledWith('git', expect.any(Object))
    expect(execFile).toHaveBeenCalledOnce()
    const [file, , options] = execFile.mock.calls[0]!
    expect(file).toBe(GIT)
    expect(options).toMatchObject({ cwd: project, windowsHide: true })
  })

  it('looks git up once', async () => {
    locateCommand.mockResolvedValue(GIT)
    await runGit(['status'], { cwd: project, timeout: 1000 })
    await runGit(['branch'], { cwd: project, timeout: 1000 })
    expect(locateCommand).toHaveBeenCalledOnce()
    expect(execFile.mock.calls.map((call) => call[0])).toEqual([GIT, GIT])
  })

  it.runIf(process.platform === 'win32')('on Windows only counts a program as git', async () => {
    locateCommand.mockResolvedValue(GIT)
    await gitFile()
    const env = locateCommand.mock.calls[0]![1]!
    const pathExt = Object.entries(env).filter(([key]) => key.toUpperCase() === 'PATHEXT')
    expect(pathExt).toEqual([['PATHEXT', '.COM;.EXE']])
  })

  it('fails as a missing git always did, without running anything, when git is not found', async () => {
    locateCommand.mockResolvedValue(undefined)
    await expect(runGit(['status'], { cwd: project, timeout: 1000 })).rejects.toMatchObject({
      code: 'ENOENT',
      stdout: '',
      stderr: '',
    })
    expect(execFile).not.toHaveBeenCalled()
  })

  it('refuses a relative answer instead of running it from the folder', async () => {
    locateCommand.mockResolvedValue('git.exe')
    await expect(gitFile()).resolves.toBeUndefined()
    await expect(runGit(['status'], { cwd: project, timeout: 1000 })).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(execFile).not.toHaveBeenCalled()
  })

  it('ends git with everything it started when it is called off, and only then', async () => {
    locateCommand.mockResolvedValue(GIT)
    killTree.mockClear()
    const first = ownedGit()
    spawnOwned.mockReset().mockReturnValue(first.child)
    const stop = new AbortController()
    const running = runGit(['clone'], { cwd: project, timeout: 60_000, signal: stop.signal })
    await vi.waitFor(() => expect(spawnOwned).toHaveBeenCalledOnce())
    expect(spawnOwned.mock.calls[0]!.slice(0, 2)).toEqual([GIT, guardedArgs(['clone'])])
    expect(spawnOwned.mock.calls[0]![2]).toMatchObject({ cwd: project, windowsHide: true })
    first.child.stderr.write('fatal: ')
    expect(killTree).not.toHaveBeenCalled()
    stop.abort()
    expect(killTree).toHaveBeenCalledExactlyOnceWith(first.child)
    first.end(null)
    await expect(running).rejects.toMatchObject({
      message: 'git was called off',
      stderr: 'fatal: ',
    })

    // One that is over is left alone, and one called off before it starts never starts.
    const second = ownedGit()
    spawnOwned.mockReset().mockReturnValue(second.child)
    const later = new AbortController()
    const done = runGit(['status'], { cwd: project, timeout: 60_000, signal: later.signal })
    await vi.waitFor(() => expect(spawnOwned).toHaveBeenCalledOnce())
    second.child.stdout.write('out\n')
    second.end(0)
    await expect(done).resolves.toEqual({ stdout: 'out\n', stderr: '' })
    later.abort()
    expect(killTree).toHaveBeenCalledOnce()
    await expect(
      runGit(['status'], { cwd: project, timeout: 60_000, signal: later.signal }),
    ).rejects.toThrow()
    expect(spawnOwned).toHaveBeenCalledOnce()
  })

  it('ends one that can be called off when it takes too long, and passes a failure on', async () => {
    locateCommand.mockResolvedValue(GIT)
    killTree.mockClear()
    const { signal } = new AbortController()
    const slow = ownedGit()
    spawnOwned.mockReset().mockReturnValue(slow.child)
    const running = runGit(['clone'], { cwd: project, timeout: 20, signal })
    await vi.waitFor(() => expect(killTree).toHaveBeenCalledExactlyOnceWith(slow.child))
    slow.end(null)
    await expect(running).rejects.toThrow('git took too long')

    const failing = ownedGit()
    spawnOwned.mockReset().mockReturnValue(failing.child)
    const refused = runGit(['clone'], { cwd: project, timeout: 60_000, signal })
    await vi.waitFor(() => expect(spawnOwned).toHaveBeenCalledOnce())
    failing.child.stderr.write('fatal: no such repository')
    failing.end(128)
    await expect(refused).rejects.toMatchObject({ code: 128, stderr: 'fatal: no such repository' })
  })

  it('looks again after git was not found', async () => {
    locateCommand.mockResolvedValueOnce(undefined).mockResolvedValue(GIT)
    await expect(gitFile()).resolves.toBeUndefined()
    await expect(gitFile()).resolves.toBe(GIT)
  })

  it('degrades the panel the way it already does without git', async () => {
    locateCommand.mockResolvedValue(undefined)
    await expect(readChanges(project)).resolves.toMatchObject({ repo: false, files: [] })
    await expect(listAllFiles(path.join(project, 'missing'))).resolves.toEqual({ files: [] })
    expect(execFile).not.toHaveBeenCalled()
  })

  it('tells Changes that git is missing rather than that the folder has no repository', async () => {
    locateCommand.mockResolvedValue(undefined)
    await expect(readChanges(project)).resolves.toEqual({
      repo: false,
      root: project,
      branch: null,
      files: [],
      git: 'missing',
    })
  })

  it('says nothing about git for a folder outside any repository', async () => {
    locateCommand.mockResolvedValue(GIT)
    execFile.mockImplementation((_file, _args, _options, done) => {
      done(Object.assign(new Error('not a git repository'), { code: 128 }), '', 'fatal')
    })
    await expect(readChanges(project)).resolves.toEqual({
      repo: false,
      root: project,
      branch: null,
      files: [],
    })
  })

  it('runs every panel git command by its full path', async () => {
    locateCommand.mockResolvedValue(GIT)
    execFile.mockImplementation((_file, args, _options, done) => {
      done(null, args.includes('--show-toplevel') ? `${project}\n` : '', '')
    })
    await readChanges(project)
    expect(execFile.mock.calls.length).toBeGreaterThan(3)
    for (const [file] of execFile.mock.calls) expect(file).toBe(GIT)
  })
})

describe('starting a repository from Changes', () => {
  const notARepository = Object.assign(new Error('not a git repository'), { code: 128 })
  let folder = ''
  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'host-git-init-'))
    return () => rm(folder, { recursive: true, force: true })
  })

  it('runs git init on main in the folder, guarded, by git’s full path', async () => {
    locateCommand.mockResolvedValue(GIT)
    execFile.mockImplementation((_file, args, _options, done) => {
      if (args.includes('rev-parse')) done(notARepository, '', '')
      else done(null, '', '')
    })
    await expect(startRepository(folder)).resolves.toEqual({ ok: true })
    const init = execFile.mock.calls.at(-1)!
    expect(init[0]).toBe(GIT)
    expect(init[1].slice(4)).toEqual(['init', '-b', 'main'])
    expect(init[2]).toMatchObject({ cwd: folder, windowsHide: true })
  })

  it('falls back to a plain init on a git without -b', async () => {
    locateCommand.mockResolvedValue(GIT)
    execFile.mockImplementation((_file, args, _options, done) => {
      if (args.includes('rev-parse') || args.includes('-b')) done(notARepository, '', 'unknown')
      else done(null, '', '')
    })
    await expect(startRepository(folder)).resolves.toEqual({ ok: true })
    expect(execFile.mock.calls.at(-1)![1].slice(4)).toEqual(['init'])
  })

  it('starts nothing inside a repository, without git, or in a folder that is gone', async () => {
    locateCommand.mockResolvedValue(GIT)
    execFile.mockImplementation((_file, _args, _options, done) => done(null, `${folder}\n`, ''))
    await expect(startRepository(folder)).resolves.toMatchObject({ ok: false })
    expect(execFile.mock.calls.some((call) => call[1].includes('init'))).toBe(false)

    forgetGitForTests()
    locateCommand.mockResolvedValue(undefined)
    await expect(startRepository(folder)).resolves.toEqual({
      ok: false,
      error: 'Git isn’t installed.',
    })
    await expect(startRepository(path.join(folder, 'gone'))).resolves.toMatchObject({ ok: false })
    expect(execFile.mock.calls.some((call) => call[1].includes('init'))).toBe(false)
  })
})

describe('host git guards', () => {
  const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null'
  const GUARD = ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${NULL_DEVICE}`]

  it('runs every command with the folder’s fsmonitor and hooks turned off', async () => {
    locateCommand.mockResolvedValue(GIT)
    await runGit(['status', '--porcelain'], { cwd: project, timeout: 1000 })
    expect(execFile.mock.calls[0]![1]).toEqual([...GUARD, 'status', '--porcelain'])
  })

  it('shows diffs without an external diff program or textconv', () => {
    expect(guardedArgs(['diff', '-M', 'HEAD', '--', 'a'])).toEqual([
      ...GUARD,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '-M',
      'HEAD',
      '--',
      'a',
    ])
    expect(guardedArgs(['show', 'HEAD'])).toEqual([
      ...GUARD,
      'show',
      '--no-ext-diff',
      '--no-textconv',
      'HEAD',
    ])
    expect(guardedArgs(['branch'])).toEqual([...GUARD, 'branch'])
  })

  it('guards every git command the Changes panel runs, diffs included', async () => {
    locateCommand.mockResolvedValue(GIT)
    execFile.mockImplementation((_file, args, _options, done) => {
      done(null, args.includes('--show-toplevel') ? `${project}\n` : '', '')
    })
    await readChanges(project)
    await readPatch(project, { file: 'a.ts', status: 'modified', added: 1, removed: 0 })
    const calls = execFile.mock.calls.map((call) => call[1])
    for (const args of calls) expect(args.slice(0, 4)).toEqual(GUARD)
    const diffs = calls.filter((args) => args[4] === 'diff')
    expect(diffs).toHaveLength(2)
    for (const args of diffs) expect(args.slice(5, 7)).toEqual(['--no-ext-diff', '--no-textconv'])
  })

  it('guards a clone too', async () => {
    locateCommand.mockResolvedValue(GIT)
    const parent = await mkdtemp(path.join(tmpdir(), 'host-git-'))
    try {
      const address = 'https://github.com/example/repo.git'
      await expect(cloneProject(parent, address)).resolves.toEqual({
        path: path.join(parent, 'repo'),
      })
      expect(execFile.mock.calls[0]![1]).toEqual([
        ...GUARD,
        'clone',
        '--',
        address,
        path.join(parent, 'repo'),
      ])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  it('hands gh the same settings for the git it runs when checking out a pull request', async () => {
    const gh = { file: path.resolve('/tools/gh.exe'), env: {}, shim: false }
    tools.locate.mockResolvedValue(gh)
    tools.runTool.mockResolvedValue({ code: 0, stdout: '', stderr: '' })
    await expect(checkoutPullRequest(project, 'owner/repo', 7)).resolves.toBeNull()
    expect(tools.runTool.mock.calls[0]![2]).toMatchObject({
      cwd: project,
      env: {
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'core.fsmonitor',
        GIT_CONFIG_VALUE_0: 'false',
        GIT_CONFIG_KEY_1: 'core.hooksPath',
        GIT_CONFIG_VALUE_1: NULL_DEVICE,
      },
    })
  })

  it('adds its settings after any the environment already has', () => {
    expect(
      gitGuardEnvironment({
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'user.name',
        GIT_CONFIG_VALUE_0: 'x',
      }),
    ).toEqual({
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_1: 'core.fsmonitor',
      GIT_CONFIG_VALUE_1: 'false',
      GIT_CONFIG_KEY_2: 'core.hooksPath',
      GIT_CONFIG_VALUE_2: NULL_DEVICE,
    })
  })
})

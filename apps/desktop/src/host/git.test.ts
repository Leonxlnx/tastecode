import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Done = (error: Error | null, stdout: string, stderr: string) => void

const { execFile, locateCommand } = vi.hoisted(() => ({
  execFile: vi.fn<(file: string, args: string[], options: object, done: Done) => void>(),
  locateCommand: vi.fn<(name: string, env?: NodeJS.ProcessEnv) => Promise<string | undefined>>(),
}))

vi.mock('node:child_process', () => ({ execFile }))
vi.mock('@harness/proc/cli', () => ({ locateCommand }))

const { forgetGitForTests, gitFile, runGit } = await import('./git')
const { listAllFiles, readChanges } = await import('./panel')

const answer = (_file: string, _args: string[], _options: object, done: Done) => {
  done(null, 'out\n', '')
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

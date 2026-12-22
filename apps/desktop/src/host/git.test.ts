import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tool } from './tools'

type Ran = { code: number | null; stdout: string; stderr: string }

const { runGit, gitFile, tools } = vi.hoisted(() => ({
  runGit: vi.fn<typeof import('@harness/proc/git').runGit>(),
  gitFile: vi.fn<typeof import('@harness/proc/git').gitFile>(),
  tools: {
    locate: vi.fn<(name: string) => Promise<Tool | null>>(),
    runTool: vi.fn<(tool: Tool, args: string[], options?: object) => Promise<Ran>>(),
    startTool: vi.fn(),
    stopTool: vi.fn(),
  },
}))

vi.mock('@harness/proc/git', async (original) => ({
  ...(await original<typeof import('@harness/proc/git')>()),
  runGit,
  gitFile,
}))
vi.mock('./tools', () => tools)

const git = await vi.importActual<typeof import('@harness/proc/git')>('@harness/proc/git')
const { listAllFiles, readChanges, readPatch, startRepository } = await import('./panel')
const { cloneProject } = await import('./projects')
const { checkoutPullRequest } = await import('./github')

const project = path.resolve('/work/opened')
const notARepository = new git.GitError('not a git repository', 128, 'fatal: not a git repository')
const missing = new git.GitError('git isn’t installed (not found on PATH)', 'ENOENT')

beforeEach(() => {
  runGit.mockReset()
  gitFile.mockReset()
  gitFile.mockResolvedValue(path.resolve('/tools/git'))
})

describe('without git', () => {
  beforeEach(() => {
    runGit.mockRejectedValue(missing)
    gitFile.mockResolvedValue(undefined)
  })

  it('tells Changes that git is missing rather than that the folder has no repository', async () => {
    await expect(readChanges(project)).resolves.toEqual({
      repo: false,
      root: project,
      branch: null,
      files: [],
      git: 'missing',
    })
  })

  it('still lists files', async () => {
    await expect(listAllFiles(path.join(project, 'missing'))).resolves.toEqual({ files: [] })
  })
})

it('says nothing about git for a folder outside any repository', async () => {
  runGit.mockRejectedValue(notARepository)
  await expect(readChanges(project)).resolves.toEqual({
    repo: false,
    root: project,
    branch: null,
    files: [],
  })
})

describe('starting a repository from Changes', () => {
  let folder = ''
  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'host-git-init-'))
    return () => rm(folder, { recursive: true, force: true })
  })

  it('runs git init on main in the folder', async () => {
    runGit.mockImplementation(async (args) => {
      if (args[0] === 'rev-parse') throw notARepository
      return { stdout: '', stderr: '' }
    })
    await expect(startRepository(folder)).resolves.toEqual({ ok: true })
    expect(runGit).toHaveBeenLastCalledWith(
      ['init', '-b', 'main'],
      expect.objectContaining({ cwd: folder }),
    )
  })

  it('falls back to a plain init on a git without -b', async () => {
    runGit.mockImplementation(async (args) => {
      if (args[0] === 'rev-parse' || args.includes('-b')) throw notARepository
      return { stdout: '', stderr: '' }
    })
    await expect(startRepository(folder)).resolves.toEqual({ ok: true })
    expect(runGit).toHaveBeenLastCalledWith(['init'], expect.objectContaining({ cwd: folder }))
  })

  it('starts nothing inside a repository, without git, or in a folder that is gone', async () => {
    runGit.mockResolvedValue({ stdout: `${folder}\n`, stderr: '' })
    await expect(startRepository(folder)).resolves.toMatchObject({ ok: false })

    gitFile.mockResolvedValue(undefined)
    await expect(startRepository(folder)).resolves.toEqual({
      ok: false,
      error: 'Git isn’t installed.',
    })
    await expect(startRepository(path.join(folder, 'gone'))).resolves.toMatchObject({ ok: false })
    expect(runGit.mock.calls.some(([args]) => args.includes('init'))).toBe(false)
  })
})

describe('a repository that arrives with its own config', () => {
  let root = ''
  let repo = ''
  const plain = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  const ran = () => readdirSync(root).filter((name) => name.startsWith('ran-'))

  beforeEach(() => {
    runGit.mockImplementation(git.runGit)
    gitFile.mockImplementation(git.gitFile)
    root = mkdtempSync(path.join(tmpdir(), 'host-git-'))
    repo = path.join(root, 'project')
    mkdirSync(repo)
    plain('init', '-q', '-b', 'main')
    plain('config', 'user.email', 'test@example.com')
    plain('config', 'user.name', 'Test')
    plain('config', 'core.autocrlf', 'false')
    writeFileSync(path.join(repo, 'a.txt'), 'one\n')
    writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=x diff=x\n')
    plain('add', '.')
    plain('commit', '-q', '-m', 'first')
  })
  afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

  it('starts nothing its config names when Changes reads it', async () => {
    const mark = (name: string) =>
      `echo ran >> '${path.join(root, `ran-${name}`).replaceAll('\\', '/')}'`
    plain('config', 'core.fsmonitor', mark('fsmonitor'))
    plain('config', 'filter.x.clean', `${mark('clean')}; cat`)
    plain('config', 'diff.external', mark('external'))
    plain('config', 'diff.x.textconv', `${mark('textconv')}; cat`)
    // Same size and an old time: git has to read the file to see that it changed.
    writeFileSync(path.join(repo, 'a.txt'), 'two\n')
    utimesSync(path.join(repo, 'a.txt'), 1_600_000_000, 1_600_000_000)

    const changes = await readChanges(repo)
    expect(changes.files).toEqual([{ file: 'a.txt', status: 'modified', added: 1, removed: 1 }])
    const { patch } = await readPatch(changes.root, changes.files[0]!)
    expect(patch).toContain('+two')
    await listAllFiles(repo)
    expect(ran()).toEqual([])
  }, 60_000)

  it('leaves the index file alone, so an agent’s own git never finds it locked', async () => {
    const index = path.join(repo, '.git', 'index')
    const saved = readFileSync(index)
    // Only the time changed: a plain diff would write the new time into the index.
    utimesSync(path.join(repo, 'a.txt'), 1_600_000_000, 1_600_000_000)
    expect((await readChanges(repo)).files).toEqual([])
    await readPatch(repo, { file: 'a.txt', status: 'modified', added: 1, removed: 0 })
    expect(readFileSync(index).equals(saved)).toBe(true)
  }, 60_000)
})

it('clones by the address and folder it was given', async () => {
  runGit.mockResolvedValue({ stdout: '', stderr: '' })
  const parent = await mkdtemp(path.join(tmpdir(), 'host-git-clone-'))
  try {
    const address = 'https://github.com/example/repo.git'
    const target = path.join(parent, 'repo')
    await expect(cloneProject(parent, address)).resolves.toEqual({ path: target })
    expect(runGit).toHaveBeenCalledExactlyOnceWith(['clone', '--', address, target], {
      cwd: parent,
      timeoutMs: 600_000,
    })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

it('hands gh the guards for the git it runs when checking out a pull request', async () => {
  const gh = { file: path.resolve('/tools/gh.exe'), env: {}, shim: false }
  tools.locate.mockResolvedValue(gh)
  tools.runTool.mockResolvedValue({ code: 0, stdout: '', stderr: '' })
  await expect(checkoutPullRequest(project, 'owner/repo', 7)).resolves.toBeNull()
  expect(tools.runTool.mock.calls[0]![2]).toMatchObject({
    cwd: project,
    env: git.gitGuardEnvironment({}),
  })
})

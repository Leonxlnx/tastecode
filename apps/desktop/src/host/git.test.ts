import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runGit, gitFile } = vi.hoisted(() => ({
  runGit: vi.fn<typeof import('@harness/proc/git').runGit>(),
  gitFile: vi.fn<typeof import('@harness/proc/git').gitFile>(),
}))

vi.mock('@harness/proc/git', async (original) => ({
  ...(await original<typeof import('@harness/proc/git')>()),
  runGit,
  gitFile,
}))

const git = await vi.importActual<typeof import('@harness/proc/git')>('@harness/proc/git')
const { listAllFiles, listFolder, readBranches, readChanges, readPatch, startRepository } =
  await import('./panel')
const { cloneProject } = await import('./projects')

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

describe('when git gives no answer', () => {
  const nothing = { repo: false, root: project, branch: null, files: [], git: 'failed' }

  it('never calls a folder committed because git status ran out of time', async () => {
    runGit.mockImplementation(async (args) => {
      if (args.includes('--show-toplevel')) return { stdout: `${project}\n`, stderr: '' }
      if (args[0] === 'status') throw new git.GitError('too slow', null, '', ' M a.txt\0', true)
      return { stdout: '', stderr: '' }
    })
    await expect(readChanges(project)).resolves.toEqual(nothing)
  })

  it('says of a folder that is gone that it is gone, not that git was slow', async () => {
    // Started in no folder, git says nothing at all.
    runGit.mockRejectedValue(new git.GitError('spawn git ENOENT', 'ENOENT'))
    const removed = path.join(tmpdir(), 'host-git-removed', 'checkout')
    await expect(readChanges(removed)).resolves.toEqual({
      ...nothing,
      root: removed,
      error: 'The folder was moved or deleted.',
    })
    await expect(readChanges(tmpdir())).resolves.toEqual({ ...nothing, root: tmpdir() })
  })

  it('tells a folder git refuses from one that has no repository, in git’s words', async () => {
    const words = "fatal: detected dubious ownership in repository at '/work/opened'\nTo add an"
    runGit.mockRejectedValue(new git.GitError('refused', 128, words))
    await expect(readChanges(project)).resolves.toEqual({
      ...nothing,
      error: "detected dubious ownership in repository at '/work/opened'",
    })
    await expect(startRepository(tmpdir())).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('dubious ownership'),
    })
    expect(runGit.mock.calls.some(([args]) => args.includes('init'))).toBe(false)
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

  it('lists the opened folder’s own files, the ones a commit from there takes', async () => {
    const opened = path.join(repo, 'apps', 'web')
    mkdirSync(opened, { recursive: true })
    writeFileSync(path.join(opened, 'page.txt'), 'one\n')
    writeFileSync(path.join(repo, 'move.txt'), 'a file that moves into the folder\n')
    plain('add', '.')
    plain('commit', '-q', '-m', 'web')
    plain('config', 'diff.relative', 'true')
    writeFileSync(path.join(opened, 'page.txt'), 'one\ntwo\n')
    writeFileSync(path.join(opened, 'new.txt'), 'new\n')
    writeFileSync(path.join(repo, 'a.txt'), 'changed outside\n')
    plain('mv', 'move.txt', 'apps/web/move.txt')

    const listed = await readChanges(opened)
    expect(listed.files).toEqual([
      { file: 'apps/web/move.txt', status: 'added', added: 1, removed: 0 },
      { file: 'apps/web/new.txt', status: 'untracked', added: 1, removed: 0 },
      { file: 'apps/web/page.txt', status: 'modified', added: 1, removed: 0 },
    ])
    expect(path.resolve(listed.root)).toBe(
      path.resolve(plain('rev-parse', '--show-toplevel').trim()),
    )
    // As the server commits it.
    execFileSync('git', ['add', '--all', '--', '.'], { cwd: opened, windowsHide: true })
    execFileSync('git', ['commit', '-q', '-m', 'done', '--', '.'], {
      cwd: opened,
      windowsHide: true,
    })
    const committed = plain('show', '--no-relative', '--no-renames', '--name-only', '--format=')
    expect(committed.trim().split('\n').sort()).toEqual(listed.files.map((one) => one.file))
    expect((await readChanges(opened)).files).toEqual([])
  }, 60_000)

  it('says what a diff without lines is about', async () => {
    writeFileSync(path.join(repo, 'run.sh'), 'echo\n')
    plain('add', '.')
    plain('commit', '-q', '-m', 'run')
    plain('mv', 'a.txt', 'b.txt')
    writeFileSync(path.join(repo, 'staged.txt'), '')
    plain('add', 'staged.txt')
    writeFileSync(path.join(repo, 'blank.txt'), '')
    if (process.platform === 'win32') plain('update-index', '--chmod=+x', 'run.sh')
    else chmodSync(path.join(repo, 'run.sh'), 0o755)

    const { files } = await readChanges(repo)
    const said = await Promise.all(
      files.map(async (change) => [change.file, (await readPatch(repo, change)).nothing]),
    )
    expect(Object.fromEntries(said)).toEqual({
      'b.txt': 'renamed',
      'blank.txt': 'empty',
      'run.sh': 'mode',
      'staged.txt': 'empty',
    })
    // Put back, or taken away, since the list was read.
    await expect(
      readPatch(repo, { file: '.gitattributes', status: 'modified', added: 1, removed: 0 }),
    ).resolves.toEqual({ patch: '', nothing: 'same' })
    await expect(
      readPatch(repo, { file: 'gone.txt', status: 'untracked', added: 1, removed: 0 }),
    ).resolves.toEqual({ patch: '', nothing: 'unread' })
  }, 60_000)

  it('shows the same hunks whatever git is set to print', async () => {
    const lines = Array.from({ length: 30 }, (_, at) => `line ${at + 1}`)
    writeFileSync(path.join(repo, 'long.txt'), `${lines.join('\n')}\n`)
    plain('add', 'long.txt')
    plain('commit', '-q', '-m', 'long')
    lines[9] = 'ten'
    lines[19] = 'twenty'
    writeFileSync(path.join(repo, 'long.txt'), `${lines.join('\n')}\n`)
    plain('config', 'color.ui', 'always')
    plain('config', 'diff.interHunkContext', '10')
    plain('config', 'diff.context', '1')
    const { patch, nothing } = await readPatch(repo, {
      file: 'long.txt',
      status: 'modified',
      added: 2,
      removed: 2,
    })
    expect(nothing).toBeUndefined()
    expect(patch!.split('\n').filter((line) => line.startsWith('@@'))).toEqual([
      expect.stringMatching(/^@@ -7,7 \+7,7 @@/),
      expect.stringMatching(/^@@ -17,7 \+17,7 @@/),
    ])
  }, 60_000)

  it('reads no more of a large new file than it shows, and none twice', async () => {
    const line = `${'x'.repeat(99)}\n`
    writeFileSync(path.join(repo, 'data.csv'), line.repeat(20_000))
    writeFileSync(path.join(repo, 'data.bin'), Buffer.alloc(2_000_000))
    writeFileSync(path.join(repo, 'notes.md'), 'one\ntwo\nthree')
    const noted = { file: 'notes.md', status: 'untracked', added: 3, removed: 0 }
    const listed = await readChanges(repo)
    expect(listed.files).toEqual([
      { file: 'data.bin', status: 'untracked', added: 0, removed: 0, binary: true },
      { file: 'data.csv', status: 'untracked', added: 0, removed: 0 },
      noted,
    ])
    const { patch, truncated } = await readPatch(repo, listed.files[1]!)
    expect(truncated).toBe(true)
    expect(patch!.length).toBeLessThan(1_100_000)
    expect(patch!.endsWith(`+${line.trimEnd()}`)).toBe(true)

    // As large and as old as before: it is not looked into again. A new time counts it anew.
    const notes = path.join(repo, 'notes.md')
    const old = new Date(1_600_000_000_000)
    utimesSync(notes, old, old)
    expect((await readChanges(repo)).files).toContainEqual(noted)
    writeFileSync(notes, 'one\ntwo three')
    utimesSync(notes, old, old)
    expect((await readChanges(repo)).files).toContainEqual(noted)
    utimesSync(notes, new Date(), new Date())
    expect((await readChanges(repo)).files).toContainEqual({ ...noted, added: 2 })
  }, 60_000)

  it('lists the project’s own files before new ones', async () => {
    writeFileSync(path.join(repo, '0-new.txt'), 'new\n')
    expect((await listAllFiles(repo)).files).toEqual(['.gitattributes', 'a.txt', '0-new.txt'])
  }, 60_000)

  it('knows the ignored ones of a folder by any name, also among thousands', async () => {
    const folder = path.join(repo, 'photos')
    mkdirSync(path.join(folder, 'build'), { recursive: true })
    writeFileSync(path.join(folder, '.gitignore'), '*.log\nbuild/\n')
    const ignored = ['build', 'a b.log', '\u00dcbersicht.log']
    for (const name of ignored.slice(1)) writeFileSync(path.join(folder, name), '')
    // More names than fit in one command on Windows.
    for (let i = 0; i < 700; i++)
      writeFileSync(path.join(folder, `a-photo-with-quite-an-ordinary-long-name-${i}.txt`), '')
    const { entries } = await listFolder(folder, repo)
    expect(entries.filter((one) => one.ignored).map((one) => one.name)).toEqual(ignored)
    expect(entries).toHaveLength(704)
  }, 60_000)

  it.skipIf(!canCreateSymlinks())(
    'knows the ignored ones beside a link to a folder',
    async () => {
      const folder = path.join(repo, 'linked')
      mkdirSync(path.join(folder, 'releases'), { recursive: true })
      mkdirSync(path.join(folder, 'node_modules'))
      writeFileSync(path.join(folder, '.gitignore'), '*.log\nnode_modules/\nlatest\n')
      for (const name of ['a.log', 'z.log']) writeFileSync(path.join(folder, name), '')
      for (const name of ['current', 'latest'])
        symlinkSync(path.join(folder, 'releases'), path.join(folder, name), 'dir')
      const { entries } = await listFolder(folder, repo)
      expect(entries.filter((one) => one.ignored).map((one) => one.name)).toEqual([
        'latest',
        'node_modules',
        'a.log',
        'z.log',
      ])
      expect(entries).toContainEqual({ name: 'current', dir: true, ignored: false })
    },
    60_000,
  )

  it('leaves out a submodule the repository says to ignore, which no commit takes', async () => {
    const library = path.join(root, 'library')
    execFileSync('git', ['clone', '-q', repo, library], { windowsHide: true })
    plain('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'lib')
    plain('commit', '-q', '-m', 'library')
    writeFileSync(path.join(repo, 'lib', 'a.txt'), 'built\n')
    expect((await readChanges(repo)).files.map((one) => one.file)).toEqual(['lib'])

    plain('config', '-f', '.gitmodules', 'submodule.lib.ignore', 'dirty')
    plain('commit', '-q', '-a', '-m', 'ignore')
    expect(plain('status', '--porcelain')).toBe('')
    expect((await readChanges(repo)).files).toEqual([])
  }, 60_000)

  it('names only real branches, as git switch takes them', async () => {
    plain('branch', 'release')
    plain('tag', 'release')
    await expect(readBranches(repo)).resolves.toEqual({
      branch: 'main',
      branches: ['main', 'release'],
    })
    plain('switch', '-q', 'release')
    expect((await readBranches(repo)).branch).toBe('release')
    // A commit checked out instead of a branch: git's own list then starts with "(no branch)".
    plain('checkout', '-q', '--detach')
    await expect(readBranches(repo)).resolves.toEqual({
      branch: null,
      branches: ['main', 'release'],
    })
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
    expect(runGit).toHaveBeenCalledExactlyOnceWith(['clone', '--progress', '--', address, target], {
      cwd: parent,
      quietMs: 600_000,
    })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

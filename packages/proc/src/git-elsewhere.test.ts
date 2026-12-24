import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as files from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { repositoryOverrides, RepositoryElsewhere } from './git-config.js'
import { runGit } from './git.js'
import { spawnOwned } from './kill.js'
import { canCreateSymlinks } from './symlink.test-support.js'

vi.mock('node:fs/promises', { spy: true })
vi.mock('./kill.js', { spy: true })

const HOST = 'no-such-host.invalid'
const on = (host: string) =>
  process.platform === 'win32' ? `//${host}/share` : `/net/${host}/share`
const share = on(HOST)
const canSymlink = canCreateSymlinks()

let root: string
let project: string
const before = process.env['HARNESS_WORKTREE_DIR']

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'harness-git-elsewhere-')))
  project = path.join(root, 'project')
  mkdirSync(path.join(project, 'src'), { recursive: true })
  vi.clearAllMocks()
})
afterEach(() => {
  if (before === undefined) delete process.env['HARNESS_WORKTREE_DIR']
  else process.env['HARNESS_WORKTREE_DIR'] = before
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const dotGit = (text: string, folder = project) => writeFileSync(path.join(folder, '.git'), text)
/** What git asks of a folder before it takes it for a repository. */
function repository(folder: string): string {
  const at = path.join(folder, '.git')
  for (const name of ['objects', 'refs']) mkdirSync(path.join(at, name), { recursive: true })
  writeFileSync(path.join(at, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(at, 'config'), '')
  return at
}
/** Every path looked up here. */
const lookedUp = () =>
  [files.lstat, files.open, files.readlink, files.realpath, files.stat].flatMap((one) =>
    vi.mocked(one as typeof files.lstat).mock.calls.map(([file]) => String(file)),
  )
const guard = (cwd: string) =>
  repositoryOverrides({ cwd, submodules: 'none', git: async () => ({ stdout: Buffer.from('') }) })

describe('a repository that is on another computer', () => {
  const away: Array<[string, () => string | void, string?]> = [
    ['a .git file names it', () => dotGit(`gitdir: ${share}/repo\n`)],
    ['a .git file above names it', () => (dotGit(`gitdir: ${share}/repo\n`), 'src')],
    [
      'the .git beside it is none, and one above names it',
      () => {
        dotGit(`gitdir: ${share}/repo\n`)
        mkdirSync(path.join(project, 'src', '.git'))
        return 'src'
      },
    ],
    [
      'the repository shares its files with it',
      () => writeFileSync(path.join(repository(project), 'commondir'), `${share}/repo\n`),
    ],
    ...(canSymlink
      ? ([
          [
            '.git is a link to it',
            () => symlinkSync(share, path.join(project, '.git'), 'dir'),
            path.join('project', '.git'),
          ],
          [
            'its config is a link to it',
            () => {
              const config = path.join(repository(project), 'config')
              rmSync(config)
              symlinkSync(`${share}/config`, config, 'file')
            },
            path.join('.git', 'config'),
          ],
        ] as typeof away)
      : []),
  ]
  it.each(away)('counts as none and is not looked up: %s', async (_, make, linked) => {
    const cwd = path.join(project, make() ?? '')
    for (const userAction of [false, true])
      await expect(runGit(['status'], { cwd, userAction })).rejects.toMatchObject({
        code: 128,
        stderr: 'fatal: not a git repository: its .git leads to another computer',
      })
    expect(spawnOwned).not.toHaveBeenCalled()
    expect(lookedUp().filter((file) => file.includes(HOST))).toEqual([])
    // Opening a link would follow it.
    const opened = vi.mocked(files.open).mock.calls.map(([file]) => String(file))
    if (linked) expect(opened.filter((file) => file.endsWith(linked))).toEqual([])
  })

  it('does not matter above the repository git uses', async () => {
    dotGit(`gitdir: ${share}/repo\n`)
    repository(path.join(project, 'src'))
    expect(await guard(path.join(project, 'src'))).toEqual([])
    expect(lookedUp().filter((file) => file.includes(HOST))).toEqual([])
  })

  it('is used in a checkout the app made of a project there, and no other computer’s', async () => {
    const { lstat, open, realpath } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const there = (file: unknown) => String(file).includes(HOST)
    vi.mocked(files.realpath).mockImplementation((async (file: string) =>
      there(file) ? file : realpath(file)) as unknown as typeof files.realpath)
    vi.mocked(files.lstat).mockImplementation((async (file: string) =>
      there(file) ? { isSymbolicLink: () => false } : lstat(file)) as unknown as typeof files.lstat)
    vi.mocked(files.open).mockImplementation((async (file: string, flags: string) => {
      if (there(file)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return open(file, flags)
    }) as unknown as typeof files.open)
    try {
      const trees = path.join(root, 'trees')
      process.env['HARNESS_WORKTREE_DIR'] = trees
      const checkout = path.join(trees, 'one')
      const library = path.join(checkout, 'lib')
      const other = path.join(checkout, 'other')
      for (const folder of [library, other]) mkdirSync(folder, { recursive: true })
      dotGit(`gitdir: ${share}/repo/.git/worktrees/one\n`, checkout)
      dotGit(`gitdir: ${share}/repo/.git/worktrees/one/modules/lib\n`, library)
      dotGit(`gitdir: ${on('other-host.invalid')}/repo\n`, other)
      expect(await guard(checkout)).toEqual([])
      expect(await guard(library)).toEqual([])
      await expect(guard(other)).rejects.toThrow(RepositoryElsewhere)

      // The same `.git` file anywhere else was not written by the app.
      process.env['HARNESS_WORKTREE_DIR'] = path.join(root, 'elsewhere')
      await expect(guard(checkout)).rejects.toThrow(RepositoryElsewhere)
    } finally {
      vi.mocked(files.realpath).mockReset()
      vi.mocked(files.lstat).mockReset()
      vi.mocked(files.open).mockReset()
    }
  })
})

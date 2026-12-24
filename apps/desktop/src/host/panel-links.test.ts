import { lstatSync } from 'node:fs'
import { mkdir, mkdtemp, open, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { runGit } from '@harness/proc/git'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: vi.fn(actual.open),
    readdir: vi.fn(actual.readdir),
    stat: vi.fn(actual.stat),
    writeFile: vi.fn(actual.writeFile),
  }
})

const {
  copyEntry,
  createEntry,
  listFolder,
  readChanges,
  readForView,
  readPatch,
  renameEntry,
  writeText,
} = await import('./panel')

const share =
  process.platform === 'win32'
    ? '\\\\no-such-host.invalid\\share'
    : '/net/no-such-host.invalid/share'

describe.skipIf(!canCreateSymlinks())('links in the opened folder', () => {
  let root = ''
  const at = (...names: string[]) => join(root, ...names)

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'panel-links-'))
    await mkdir(at('docs'))
    await mkdir(at('own'))
    await writeFile(at('docs', 'a.md'), 'one\n')
    await symlink('docs', at('local'), 'dir')
    await symlink(join('docs', 'a.md'), at('local.md'), 'file')
    await symlink(share, at('away'), 'dir')
    await symlink(join(share, 'a.md'), at('away.md'), 'file')
    await symlink(share, at('own', 'away'), 'dir')
    for (const looked of [open, readdir, stat, writeFile]) vi.mocked(looked).mockClear()
  })
  afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

  /** The paths looked up that go through a link to the share. */
  const lookedAway = () =>
    [open, readdir, stat, writeFile]
      .flatMap((one) => vi.mocked(one).mock.calls.map(([path]) => String(path)))
      .filter((path) => path.split(sep).some((part) => part.startsWith('away')))

  it('are followed on this computer', async () => {
    const { entries } = await listFolder(root)
    const dirs = Object.fromEntries(entries.map((one) => [one.name, one.dir]))
    expect(dirs).toMatchObject({ local: true, 'local.md': false, docs: true })
    expect((await listFolder(at('local'), root)).entries.map((one) => one.name)).toEqual(['a.md'])
    const view = await readForView(at('local.md'), undefined, root)
    expect(view).toMatchObject({ kind: 'text', text: 'one\n' })
    expect(await writeText(at('local', 'a.md'), 'two\n', undefined, undefined, root)).toMatchObject(
      { ok: true },
    )
    expect(await readForView(at('docs', 'a.md'), undefined, root)).toMatchObject({ text: 'two\n' })
  })

  it('that lead to another computer are listed, and never looked up', async () => {
    const { entries } = await listFolder(root)
    const dirs = Object.fromEntries(entries.map((one) => [one.name, one.dir]))
    expect(dirs).toMatchObject({ away: false, 'away.md': false })

    expect(await listFolder(at('away'), root)).toMatchObject({ entries: [], error: /.+/ })
    for (const path of [at('away.md'), at('away', 'a.md')]) {
      expect(await readForView(path, undefined, root)).toMatchObject({ kind: 'missing' })
      expect(await writeText(path, 'x', undefined, undefined, root)).toMatchObject({ ok: false })
    }
    expect(await createEntry(at('away', 'new.md'), false, root)).toMatchObject({ ok: false })
    expect(await copyEntry(at('away.md'), at('b.md'), root)).toMatchObject({ ok: false })
    expect(await copyEntry(at('own'), at('copy'), root)).toMatchObject({ ok: false })
    expect(await renameEntry(at('local.md'), at('away', 'b.md'), root)).toMatchObject({ ok: false })
    expect(lookedAway()).toEqual([])

    // The link itself is the project's: its name can change.
    expect(await renameEntry(at('away.md'), at('b.md'), root)).toEqual({ ok: true })
    expect(lstatSync(at('b.md')).isSymbolicLink()).toBe(true)
  })

  it('that lead to another computer are in the list of changes without a count', async () => {
    await runGit(['init', '-q'], { cwd: root })
    const { files } = await readChanges(root)
    const added = Object.fromEntries(files.map((one) => [one.file, one.added]))
    expect(added).toMatchObject({ 'away.md': 0, 'local.md': 1, 'docs/a.md': 1 })
    const away = files.find((one) => one.file === 'away.md')!
    expect(await readPatch(root, away)).toEqual({ patch: '', nothing: 'unread' })
    expect(lookedAway()).toEqual([])
  })
})

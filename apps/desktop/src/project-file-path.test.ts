import { describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { projectFilePath } from './project-file-path.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, realpath: vi.fn(actual.realpath) }
})

const canSymlink = canCreateSymlinks()

describe('projectFilePath', () => {
  it('accepts Windows and macOS files inside their selected project', async () => {
    await expect(projectFilePath('E:\\work\\site\\src\\index.ts', 'E:\\work\\site')).resolves.toBe(
      'E:\\work\\site\\src\\index.ts',
    )
    await expect(
      projectFilePath('/Users/blue/work/site/src/index.ts', '/Users/blue/work/site'),
    ).resolves.toBe('/Users/blue/work/site/src/index.ts')
  })

  it('rejects traversal, sibling, drive, relative, and network paths', async () => {
    const attempts = [
      () => projectFilePath('E:\\work\\site\\..\\secret.txt', 'E:\\work\\site'),
      () => projectFilePath('E:\\work\\sibling\\secret.txt', 'E:\\work\\site'),
      () => projectFilePath('C:\\work\\site\\secret.txt', 'E:\\work\\site'),
      () => projectFilePath('src\\index.ts', 'E:\\work\\site'),
      () => projectFilePath('\\\\server\\share\\index.ts', 'E:\\work\\site'),
    ]

    for (const attempt of attempts) await expect(attempt()).rejects.toThrow()
  })

  it('expands a stored home-relative project before validating the file', async () => {
    const file = path.join(os.homedir(), 'Developer', 'site', 'src', 'index.ts')
    await expect(projectFilePath(file, '~/Developer/site')).resolves.toBe(file)
    await expect(
      projectFilePath('/tmp/Developer/site/secret.ts', '~/Developer/site'),
    ).rejects.toThrow(/outside/)
  })

  it.skipIf(!canSymlink)(
    'follows a link on this computer, and refuses one to another before it looks there',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'tastecode-links-'))
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      try {
        await mkdir(path.join(root, 'src'))
        await writeFile(path.join(root, 'src', 'a.ts'), 'x')
        await symlink('src', path.join(root, 'local'), 'dir')
        await symlink(share, path.join(root, 'away'), 'dir')
        await symlink(path.join(share, 'a.ts'), path.join(root, 'away.ts'), 'file')
        vi.mocked(realpath).mockClear()

        for (const file of [path.join(root, 'away.ts'), path.join(root, 'away', 'a.ts')])
          await expect(projectFilePath(file, root)).rejects.toThrow('Network file paths')
        // The opened folder itself is the user's, and may be looked up.
        const looked = vi.mocked(realpath).mock.calls.map(([asked]) => asked)
        expect(looked.filter((asked) => asked !== root)).toEqual([])

        const real = await realpath(path.join(root, 'src', 'a.ts'))
        await expect(projectFilePath(path.join(root, 'local', 'a.ts'), root)).resolves.toBe(real)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  )

  it('rejects a link inside the project that resolves outside it', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tastecode-project-'))
    const outside = await mkdtemp(path.join(tmpdir(), 'tastecode-outside-'))
    const secret = path.join(outside, 'secret.txt')
    await writeFile(secret, 'x')
    // A directory junction stands in for the file link on hosts that deny
    // symlinks, so the containment check stays covered on Windows without
    // Developer Mode.
    let link = path.join(root, 'link.txt')
    if (canSymlink) {
      await symlink(secret, link)
    } else {
      await symlink(outside, path.join(root, 'linked'), 'junction')
      link = path.join(root, 'linked', 'secret.txt')
    }
    await expect(projectFilePath(link, root)).rejects.toThrow(/outside/)
    await expect(projectFilePath(secret, root)).rejects.toThrow(/outside/)
  })
})

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The desktop host's file calls, on a made-up folder: what git lists, and what's on disk.
const disk = vi.hoisted(() => ({
  listed: [] as string[],
  folders: {} as Record<string, { name: string; dir: boolean }[]>,
  lists: [] as string[],
  reads: [] as string[],
}))
vi.mock('../../host', () => ({
  listAllFiles: vi.fn(async (path: string) => {
    disk.lists.push(path)
    return { files: disk.listed, truncated: false }
  }),
  listFolder: vi.fn(async (path: string) => {
    disk.reads.push(path)
    const entries = disk.folders[path]
    return entries ? { entries } : { entries: [], error: 'ENOENT' }
  }),
}))

const { askFile, fileNow, forgetFiles } = await import('./resolve')

const ROOT = '/work/site'
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

beforeEach(() => {
  ;(window as { yolren?: unknown }).yolren = { platform: 'linux' }
  disk.listed = [
    'package.json',
    'src/a.ts',
    'src/chat/Markdown.tsx',
    'src/one/index.ts',
    'src/two/index.ts',
    'a/notes.md',
  ]
  disk.folders = {
    [ROOT]: [
      { name: 'src', dir: true },
      { name: 'dist', dir: true },
      { name: 'package.json', dir: false },
    ],
    [`${ROOT}/dist`]: [{ name: 'main.js', dir: false }],
  }
  disk.lists = []
  disk.reads = []
})

afterEach(() => forgetFiles())

describe('which named files the folder has', () => {
  it('looks up all of a moment’s names with one read of the file list, and keeps it', async () => {
    for (const name of ['src/a.ts', 'src/chat/Markdown.tsx', 'package.json']) askFile(ROOT, name)
    expect(fileNow(ROOT, 'src/a.ts')).toBeUndefined()
    await settle()
    expect(disk.lists).toEqual([ROOT])
    expect(fileNow(ROOT, 'src/a.ts')).toBe('src/a.ts')
    expect(fileNow(ROOT, 'src/chat/Markdown.tsx')).toBe('src/chat/Markdown.tsx')
    expect(fileNow(ROOT, 'package.json')).toBe('package.json')
    // Asked again: answered from what's kept, nothing read.
    askFile(ROOT, 'src/a.ts')
    askFile(ROOT, 'src/chat/Markdown.tsx')
    await settle()
    expect(disk.lists).toEqual([ROOT])
  })

  it('finds a bare name or a tail the folder has once, never one it has twice', async () => {
    for (const name of ['Markdown.tsx', 'chat/Markdown.tsx', 'index.ts', 'one/index.ts'])
      askFile(ROOT, name)
    await settle()
    expect(fileNow(ROOT, 'Markdown.tsx')).toBe('src/chat/Markdown.tsx')
    expect(fileNow(ROOT, 'chat/Markdown.tsx')).toBe('src/chat/Markdown.tsx')
    expect(fileNow(ROOT, 'index.ts')).toBeNull()
    expect(fileNow(ROOT, 'one/index.ts')).toBe('src/one/index.ts')
  })

  it("takes a diff's a/ and b/ off, unless the folder has such a folder", async () => {
    for (const name of ['b/src/a.ts', 'a/src/a.ts', 'a/notes.md']) askFile(ROOT, name)
    await settle()
    expect(fileNow(ROOT, 'b/src/a.ts')).toBe('src/a.ts')
    expect(fileNow(ROOT, 'a/src/a.ts')).toBe('src/a.ts')
    expect(fileNow(ROOT, 'a/notes.md')).toBe('a/notes.md')
  })

  it('finds a file git ignores by walking the folders; a folder answers with a slash', async () => {
    for (const name of ['dist/main.js', 'dist', 'src/gone.ts', 'nowhere/x.ts']) askFile(ROOT, name)
    await settle()
    expect(fileNow(ROOT, 'dist/main.js')).toBe('dist/main.js')
    expect(fileNow(ROOT, 'dist')).toBe('dist/')
    expect(fileNow(ROOT, 'src/gone.ts')).toBeNull()
    expect(fileNow(ROOT, 'nowhere/x.ts')).toBeNull()
  })

  it('finds a folder the listed files are in by its whole path, with no walk', async () => {
    for (const name of ['src/chat/', 'src/chat', 'SRC/chat/', 'chat/', 'src/nope/', '../src/'])
      askFile(ROOT, name)
    await settle()
    expect(fileNow(ROOT, 'src/chat/')).toBe('src/chat/')
    expect(fileNow(ROOT, 'src/chat')).toBe('src/chat/')
    // Not by its tail, and not in another case on a file system that tells cases apart.
    expect(fileNow(ROOT, 'chat/')).toBeNull()
    expect(fileNow(ROOT, 'SRC/chat/')).toBeNull()
    expect(fileNow(ROOT, 'src/nope/')).toBeNull()
    expect(fileNow(ROOT, '../src/')).toBeNull()
    expect(disk.reads.every((read) => read === ROOT || read.startsWith(`${ROOT}/`))).toBe(true)
  })

  it('an absolute path inside the folder is its file; one outside is never read', async () => {
    disk.folders['/work'] = [{ name: 'secret.txt', dir: false }]
    disk.folders['/etc'] = [{ name: 'passwd', dir: false }]
    const outside = [
      '/etc/passwd',
      '../secret.txt',
      'src/../../secret.txt',
      '/work/secret.txt',
      '~/x.ts',
    ]
    for (const name of [...outside, '/work/site/src/a.ts']) askFile(ROOT, name)
    await settle()
    expect(fileNow(ROOT, '/work/site/src/a.ts')).toBe('src/a.ts')
    for (const name of outside) expect(fileNow(ROOT, name), name).toBeNull()
    // Only the folder and the folders inside it were read.
    for (const read of [...disk.lists, ...disk.reads])
      expect(read === ROOT || read.startsWith(`${ROOT}/`), read).toBe(true)
  })

  it('looks again at a name that was missing, after a while (the agent may have made it)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      askFile(ROOT, 'src/new.ts')
      await settle()
      expect(fileNow(ROOT, 'src/new.ts')).toBeNull()
      disk.listed = [...disk.listed, 'src/new.ts']
      askFile(ROOT, 'src/new.ts')
      await settle()
      expect(fileNow(ROOT, 'src/new.ts')).toBeNull()
      vi.setSystemTime(Date.now() + 60_000)
      askFile(ROOT, 'src/new.ts')
      await settle()
      expect(fileNow(ROOT, 'src/new.ts')).toBe('src/new.ts')
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells A.ts from a.ts only where the file system does', async () => {
    askFile(ROOT, 'SRC/A.ts')
    await settle()
    expect(fileNow(ROOT, 'SRC/A.ts')).toBeNull()
    forgetFiles()
    ;(window as { yolren?: unknown }).yolren = { platform: 'win32' }
    askFile(ROOT, 'SRC/A.ts')
    await settle()
    expect(fileNow(ROOT, 'SRC/A.ts')).toBe('src/a.ts')
  })
})

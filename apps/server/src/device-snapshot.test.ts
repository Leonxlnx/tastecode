import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  captureDeviceSnapshot,
  deviceResultPatch,
  listDeviceFiles,
  prepareDeviceSnapshot,
  type DeviceSnapshot,
} from './device-snapshot.js'
import { gitRepositoryTemplate, removeTestFolder } from './git-fixture.test-support.js'

const windows = process.platform === 'win32'
const BINARY = Buffer.from([0, 1, 2, 255, 254, 0, 10, 13, 10])

const template = gitRepositoryTemplate('device-snapshot-', {
  'a.txt': 'one\ntwo\nthree\n',
  'gone.txt': 'delete me\n',
  'other.txt': 'other\n',
  'app/main.ts': 'export {}\n',
  '.gitignore': 'ignored/\n',
})

let mac: string
let pc: string
let temp: string
const savedTemp = {
  TMPDIR: process.env.TMPDIR,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
}
const cleanups: Array<() => Promise<void>> = []

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' })
const write = (root: string, file: string, content: string | Buffer) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), content)
}
const read = (root: string, file: string) => readFileSync(path.join(root, file), 'utf8')

/** Every file of a checkout and of its repository, by content. */
function fingerprint(root: string): string {
  const hash = createHash('sha256')
  for (const file of (readdirSync(root, { recursive: true }) as string[]).sort()) {
    const full = path.join(root, file)
    if (statSync(full, { throwIfNoEntry: false })?.isFile())
      hash.update(`${file}\0`).update(readFileSync(full))
  }
  return hash.digest('hex')
}

async function prepare(root: string, snapshot: DeviceSnapshot, signal?: AbortSignal) {
  const prepared = await prepareDeviceSnapshot(root, snapshot, signal)
  cleanups.push(prepared.cleanup)
  return prepared
}

/** A snapshot whose patch was written by hand, with everything else about it consistent. */
function forged(snapshot: DeviceSnapshot, patch: string, files: string[]): DeviceSnapshot {
  const bytes = Buffer.from(patch)
  return { ...snapshot, files, bytes: bytes.length, patch: bytes.toString('base64') }
}

const newFile = (file: string, mode = '100644', text = 'x') =>
  `diff --git a/${file} b/${file}\nnew file mode ${mode}\nindex 0000000..1111111\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+${text}\n`

beforeAll(() => void template.build())
afterAll(() => template.dispose())

beforeEach(() => {
  mac = template.create()
  pc = template.create()
  // A temp folder of its own shows what is left behind.
  temp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'device-temp-')))
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = temp
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
  for (const [name, value] of Object.entries(savedTemp))
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  for (const folder of [mac, pc, temp]) removeTestFolder(folder)
})

describe('sending chosen changes', () => {
  it('carries exactly the chosen files and touches neither checkout', async () => {
    write(mac, 'a.txt', 'one\nstaged\nthree\n')
    git(mac, 'add', 'a.txt')
    write(mac, 'a.txt', 'one\nstaged\nthree\nand not staged\n')
    write(mac, 'image.bin', BINARY)
    write(mac, 'new folder/ümlaut.txt', 'new\n')
    write(mac, 'other.txt', 'not chosen\n')
    write(mac, 'left out.txt', 'not chosen\n')
    rmSync(path.join(mac, 'gone.txt'))
    write(pc, 'a.txt', 'someone works here\n')
    write(pc, 'pc only.txt', 'mine\n')
    git(pc, 'add', 'a.txt')
    const before = [fingerprint(mac), fingerprint(pc)]

    expect(await listDeviceFiles(mac)).toEqual({
      base: git(mac, 'rev-parse', 'HEAD').trim(),
      tracked: ['a.txt', 'gone.txt', 'other.txt'],
      untracked: ['image.bin', 'left out.txt', 'new folder/ümlaut.txt'],
      excluded: [],
    })
    const chosen = ['new folder/ümlaut.txt', 'image.bin', 'gone.txt', 'a.txt']
    const snapshot = await captureDeviceSnapshot(mac, chosen)
    expect(snapshot.files).toEqual(['a.txt', 'gone.txt', 'image.bin', 'new folder/ümlaut.txt'])
    expect(Buffer.from(snapshot.patch, 'base64')).toHaveLength(snapshot.bytes)

    const { path: copy, cleanup } = await prepare(pc, JSON.parse(JSON.stringify(snapshot)))
    expect(read(copy, 'a.txt')).toBe('one\nstaged\nthree\nand not staged\n')
    expect(readFileSync(path.join(copy, 'image.bin'))).toEqual(BINARY)
    expect(read(copy, 'new folder/ümlaut.txt')).toBe('new\n')
    expect(existsSync(path.join(copy, 'gone.txt'))).toBe(false)
    expect(read(copy, 'other.txt')).toBe('other\n')
    expect(existsSync(path.join(copy, 'left out.txt'))).toBe(false)
    expect(existsSync(path.join(copy, 'pc only.txt'))).toBe(false)
    expect([fingerprint(mac), fingerprint(pc)]).toEqual(before)

    await cleanup()
    await cleanup()
    expect(readdirSync(temp)).toEqual([])
  })

  it('makes a repository that shares nothing and has no remote, hooks or sign-in', async () => {
    git(pc, 'remote', 'add', 'origin', 'https://user:secret@example.com/repo.git')
    git(pc, 'config', 'credential.helper', 'store')
    write(pc, '.git/hooks/post-checkout', '#!/bin/sh\necho ran > "$PWD/hook-ran"\n')
    chmodSync(path.join(pc, '.git/hooks/post-checkout'), 0o755)

    const { path: copy } = await prepare(pc, await captureDeviceSnapshot(mac, []))
    expect(git(copy, 'rev-parse', '--absolute-git-dir').trim()).toBe(
      path.join(copy, '.git').replaceAll('\\', '/'),
    )
    expect(git(copy, 'remote')).toBe('')
    expect(read(copy, '.git/config')).not.toContain('secret')
    expect(git(copy, 'config', '--get-all', 'credential.helper').split('\n').at(-2)).toBe('')
    expect(existsSync(path.join(copy, '.git/hooks'))).toBe(false)
    expect(existsSync(path.join(copy, '.git/objects/info/alternates'))).toBe(false)
    expect(existsSync(path.join(copy, 'hook-ran'))).toBe(false)
    expect(git(copy, 'status', '--porcelain')).toBe('')

    write(copy, 'a.txt', 'changed in the copy\n')
    git(
      copy,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-qam',
      'in the copy',
    )
    expect(git(pc, 'log', '--all', '--format=%s').trim()).toBe('first')
    expect(read(pc, 'a.txt')).toBe('one\ntwo\nthree\n')
  })

  it('gives the same ID for the same content, whatever the order and place', async () => {
    for (const root of [mac, pc]) {
      write(root, 'a.txt', 'same\n')
      write(root, 'b.txt', 'same\n')
    }
    git(pc, 'config', 'diff.noprefix', 'true')
    git(pc, 'config', 'diff.context', '9')
    git(pc, 'add', 'b.txt')
    const one = await captureDeviceSnapshot(mac, ['a.txt', 'b.txt'])
    const two = await captureDeviceSnapshot(pc, ['b.txt', 'a.txt', 'a.txt'])
    expect(two).toEqual(one)
    expect((await captureDeviceSnapshot(mac, ['a.txt'])).id).not.toBe(one.id)
    write(mac, 'a.txt', 'different\n')
    expect((await captureDeviceSnapshot(mac, ['a.txt', 'b.txt'])).id).not.toBe(one.id)
  })

  it('sends the commit alone when nothing is chosen', async () => {
    write(mac, 'a.txt', 'edited\n')
    const snapshot = await captureDeviceSnapshot(mac, [])
    expect(snapshot).toMatchObject({ files: [], bytes: 0, patch: '' })
    expect(read((await prepare(pc, snapshot)).path, 'a.txt')).toBe('one\ntwo\nthree\n')
  })

  it.skipIf(windows)('keeps the executable bit', async () => {
    write(mac, 'run.mjs', 'run\n')
    chmodSync(path.join(mac, 'run.mjs'), 0o755)
    chmodSync(path.join(mac, 'a.txt'), 0o755)
    const { path: copy } = await prepare(pc, await captureDeviceSnapshot(mac, ['run.mjs', 'a.txt']))
    expect(statSync(path.join(copy, 'run.mjs')).mode & 0o111).not.toBe(0)
    expect(statSync(path.join(copy, 'a.txt')).mode & 0o111).not.toBe(0)
  })

  it('takes a file that became a folder only with both sides of it', async () => {
    rmSync(path.join(mac, 'a.txt'))
    write(mac, 'a.txt/inner.txt', 'inner\n')
    await expect(captureDeviceSnapshot(mac, ['a.txt/inner.txt'])).rejects.toThrow(
      'Also choose a.txt',
    )
    const snapshot = await captureDeviceSnapshot(mac, ['a.txt', 'a.txt/inner.txt'])
    expect(read((await prepare(pc, snapshot)).path, 'a.txt/inner.txt')).toBe('inner\n')
  })

  it('takes a rename of only capitals as both files, and refuses half of it', async () => {
    git(mac, 'mv', 'a.txt', 'A.txt')
    await expect(captureDeviceSnapshot(mac, ['A.txt'])).rejects.toThrow('same name on Windows')
    const snapshot = await captureDeviceSnapshot(mac, ['A.txt', 'a.txt'])
    const { path: copy } = await prepare(pc, snapshot)
    expect(readdirSync(copy)).toContain('A.txt')
    expect(readdirSync(copy)).not.toContain('a.txt')
  })
})

describe('what is never sent', () => {
  it('lists it as excluded and refuses it by name', async () => {
    write(mac, '.env', 'TOKEN=1\n')
    write(mac, 'certs/dev.pem', 'key\n')
    write(mac, 'app/aux.ts', 'reserved on Windows\n')
    write(mac, '.gitattributes', '*.psd filter=lfs\n')
    write(mac, 'art.psd', 'large\n')
    mkdirSync(path.join(mac, 'nested'))
    git(path.join(mac, 'nested'), 'init', '-q')
    write(mac, 'nested/file.txt', 'x\n')
    if (!windows) symlinkSync('/etc/hosts', path.join(mac, 'link'))

    const listed = await listDeviceFiles(mac)
    expect(listed.untracked).toEqual(['.gitattributes'])
    expect(listed.excluded).toEqual([
      '.env',
      'app/aux.ts',
      'art.psd',
      'certs/dev.pem',
      ...(windows ? [] : ['link']),
      'nested',
    ])
    await expect(captureDeviceSnapshot(mac, ['.env'])).rejects.toThrow(
      '.env cannot be sent: it may hold credentials.',
    )
    await expect(captureDeviceSnapshot(mac, ['art.psd'])).rejects.toThrow('Git LFS')
    await expect(captureDeviceSnapshot(mac, ['nested'])).rejects.toThrow('repository of its own')
    if (!windows)
      await expect(captureDeviceSnapshot(mac, ['link'])).rejects.toThrow('symbolic links')
  })

  it('refuses paths that are not changes of this checkout', async () => {
    for (const file of [
      'other.txt',
      '../outside.txt',
      path.join(mac, 'a.txt'),
      'ignored/x',
      '.git/config',
    ])
      await expect(captureDeviceSnapshot(mac, [file])).rejects.toThrow('no changes any more')
  })

  it('keeps to the limits on files and size', async () => {
    const many = Array.from({ length: 501 }, (_, at) => `many/${at}.txt`)
    await expect(captureDeviceSnapshot(mac, many)).rejects.toThrow('501 files are too many')
    let seed = 1
    const noise = Buffer.alloc(9 * 1024 * 1024, 0)
    for (let at = 0; at < noise.length; at += 4)
      noise.writeUInt32LE((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0), at)
    write(mac, 'noise.bin', noise)
    await expect(captureDeviceSnapshot(mac, ['noise.bin'])).rejects.toThrow('larger than 8 MB')
    expect(readdirSync(temp)).toEqual([])
  })

  it('says what is missing for a folder without a repository or commit', async () => {
    const plain = path.join(temp, 'plain')
    mkdirSync(plain)
    await expect(listDeviceFiles(plain)).rejects.toThrow('is not a Git checkout')
    git(plain, 'init', '-q')
    await expect(listDeviceFiles(plain)).rejects.toThrow('has no commit yet')
  })
})

describe('refusing what arrives', () => {
  let good: DeviceSnapshot

  beforeEach(async () => {
    write(mac, 'a.txt', 'one\nchanged\nthree\n')
    good = await captureDeviceSnapshot(mac, ['a.txt'])
  })

  const refuses = async (snapshot: unknown, message: string | RegExp) => {
    const before = fingerprint(pc)
    await expect(prepare(pc, snapshot as DeviceSnapshot)).rejects.toThrow(message)
    expect(readdirSync(temp)).toEqual([])
    expect(fingerprint(pc)).toBe(before)
  }

  it('checks every field', async () => {
    await refuses(null, 'malformed')
    await refuses({ ...good, base: 'HEAD' }, 'no exact commit')
    await refuses({ ...good, base: `--upload-pack=${good.base}` }, 'no exact commit')
    await refuses({ ...good, base: 'f'.repeat(40) }, 'does not have commit ffffffffff')
    await refuses({ ...good, id: 'x' }, 'ID is malformed')
    await refuses({ ...good, id: '0'.repeat(64) }, 'content does not match their ID')
    await refuses({ ...good, files: 'a.txt' }, 'file list is malformed')
    await refuses({ ...good, files: [] }, 'file list does not match')
    await refuses({ ...good, files: ['a.txt', 'a.txt'] }, 'out of order')
    await refuses({ ...good, files: ['a.txt', 'b.txt'] }, 'file list does not match')
    await refuses({ ...good, files: ['other.txt'] }, 'file list does not match')
    await refuses(
      { ...good, files: Array.from({ length: 501 }, (_, at) => `f${at}`) },
      'more than 500 files',
    )
    await refuses({ ...good, bytes: good.bytes + 1 }, 'did not arrive whole')
    await refuses({ ...good, patch: `${good.patch.slice(0, -4)}!!!!` }, 'did not arrive whole')
    await refuses({ ...good, patch: 'A'.repeat(12 * 1024 * 1024) }, 'larger than 8 MB')
  })

  it.each([
    '../outside.txt',
    '/etc/hosts',
    'C:/Windows/x',
    'app\\..\\x',
    '.git/hooks/post-checkout',
    '.GIT/config',
    'app/.git/config',
    'GIT~1/config',
    '.g\u200cit/config',
    '.git./config',
    '.git::$INDEX_ALLOCATION/config',
    '.env',
    'app/.ssh/id_ed25519',
    'NUL.txt',
    '.gitmodules',
    'a//b',
    '',
  ])('refuses the path %j', async (file) => {
    await refuses(forged(good, newFile(file), [file]), 'is not allowed')
    // Not named in the list, it is found in the patch.
    await refuses(forged(good, newFile(file), ['a.txt']), /cannot be used/)
  })

  it('refuses links, submodules and writes through them', async () => {
    await refuses(forged(good, newFile('link', '120000', '/etc'), ['link']), 'symbolic links')
    const commit = newFile('lib', '160000', `Subproject commit ${'1'.repeat(40)}`)
    await refuses(forged(good, commit, ['lib']), 'submodules are not supported')
    await refuses(
      forged(good, newFile('link', '120000', '/tmp') + newFile('link/x.txt'), [
        'link',
        'link/x.txt',
      ]),
      'cannot be used',
    )
  })

  it('refuses names that are one file on this and other computers', async () => {
    await refuses(forged(good, newFile('b.txt') + newFile('B.txt'), ['B.txt', 'b.txt']), /ID/)
    const tree = (files: string[]) => {
      const index = path.join(mac, '.git', 'forged-index')
      const env = { ...process.env, GIT_INDEX_FILE: index }
      const run = (args: string[], input?: string) =>
        execFileSync('git', args, { cwd: mac, env, input, windowsHide: true, encoding: 'utf8' })
      run(['read-tree', good.base])
      const blob = run(['hash-object', '-w', '--stdin'], 'x\n').trim()
      run(
        ['-c', 'core.ignorecase=false', 'update-index', '--add', '--index-info'],
        files.map((file) => `100644 ${blob}\t${file}\n`).join(''),
      )
      return run(['write-tree']).trim()
    }
    const id = createHash('sha256')
      .update(`syntax-device-snapshot-1\0${good.base}\0${tree(['b.txt', 'B.txt'])}`)
      .digest('hex')
    await refuses(
      { ...forged(good, newFile('b.txt') + newFile('B.txt'), ['B.txt', 'b.txt']), id },
      'same name on Windows and macOS',
    )
  })

  it('refuses a patch that unpacks to far more than it weighs', async () => {
    const bomb = `diff --git a/big.bin b/big.bin\nnew file mode 100644\nindex ${'0'.repeat(40)}..${'1'.repeat(40)}\nGIT binary patch\nliteral 900000000\nKcmZQzU}OLQ00IC2\n\n`
    await refuses(forged(good, bomb, ['big.bin']), 'over limit 268435456')
  })

  it('refuses a project whose files would not all be there', async () => {
    write(mac, '.gitattributes', '*.psd filter=lfs\n')
    write(mac, 'art.psd', 'pointer\n')
    git(mac, '-c', 'filter.lfs.required=false', '-c', 'filter.lfs.clean=', 'add', '.')
    git(mac, 'commit', '-qm', 'lfs')
    const lfs = await captureDeviceSnapshot(mac, [])
    await expect(prepare(mac, lfs)).rejects.toThrow('Git LFS files are not supported (art.psd)')
    git(mac, 'rm', '-q', '--cached', 'art.psd')
    git(mac, 'update-index', '--add', '--cacheinfo', `160000,${good.base},lib`)
    git(mac, 'commit', '-qm', 'submodule')
    const submodule = await captureDeviceSnapshot(mac, [])
    await expect(prepare(mac, submodule)).rejects.toThrow('has submodules (lib)')
    expect(readdirSync(temp)).toEqual([])
  })

  it('stops when it is called off and leaves nothing', async () => {
    await expect(prepare(pc, good, AbortSignal.abort(new Error('stop')))).rejects.toThrow('stop')
    const control = new AbortController()
    const running = prepare(pc, good, control.signal)
    // Once its folder is there, so that there is something to leave behind.
    const watch = setInterval(() => {
      if (readdirSync(temp).length > 0) control.abort(new Error('stop now'))
    }, 1)
    await expect(running).rejects.toThrow('stop now')
    clearInterval(watch)
    expect(readdirSync(temp)).toEqual([])
  })
})

describe('what comes back', () => {
  it('holds the changes that came in and everything done since', async () => {
    write(mac, 'a.txt', 'from the mac\n')
    write(mac, 'ignored/kept.txt', 'chosen although ignored\n')
    git(mac, 'add', '--force', 'ignored/kept.txt')
    const sent = await captureDeviceSnapshot(mac, ['a.txt', 'ignored/kept.txt'])
    const { path: copy } = await prepare(pc, sent)
    expect(await deviceResultPatch(copy)).toEqual(sent)

    write(copy, 'fix.ts', 'committed\n')
    git(copy, 'add', 'fix.ts')
    git(copy, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'a fix')
    write(copy, 'other.txt', 'edited\n')
    write(copy, 'more.txt', 'new\n')
    write(copy, '.env', 'made by the test\n')
    write(copy, 'ignored/output.log', 'noise\n')
    rmSync(path.join(copy, 'gone.txt'))
    const before = fingerprint(copy)
    const result = await deviceResultPatch(copy)
    expect(fingerprint(copy)).toBe(before)
    expect(result.base).toBe(sent.base)
    expect(result.files).toEqual([
      'a.txt',
      'fix.ts',
      'gone.txt',
      'ignored/kept.txt',
      'more.txt',
      'other.txt',
    ])
    expect((await listDeviceFiles(copy)).excluded).toEqual(['.env'])

    // It is a snapshot like any other: the first device can look at it in a copy of its own.
    const { path: back } = await prepare(mac, result)
    expect(read(back, 'fix.ts')).toBe('committed\n')
    expect(read(back, 'a.txt')).toBe('from the mac\n')
    expect(existsSync(path.join(back, 'gone.txt'))).toBe(false)
    expect(read(mac, 'other.txt')).toBe('other\n')
  })

  it.skipIf(windows)('refuses to pass for whole when a file of the project cannot go', async () => {
    const { path: copy } = await prepare(pc, await captureDeviceSnapshot(mac, []))
    rmSync(path.join(copy, 'a.txt'))
    symlinkSync('other.txt', path.join(copy, 'a.txt'))
    await expect(deviceResultPatch(copy)).rejects.toThrow(
      'cannot be sent back: a.txt (symbolic links are not supported)',
    )
  })

  it('is only for copies made here', async () => {
    await expect(deviceResultPatch(mac)).rejects.toThrow('is not a copy made for a check')
  })
})

describe('other kinds of checkout', () => {
  it('works from a subfolder, a linked worktree and a shallow clone', async () => {
    write(mac, 'app/main.ts', 'export const changed = true\n')
    const snapshot = await captureDeviceSnapshot(path.join(mac, 'app'), ['app/main.ts'])
    const linked = path.join(temp, 'linked')
    git(pc, 'worktree', 'add', '-q', '--detach', linked)
    const shallow = path.join(temp, 'shallow')
    const url = `file://${windows ? '/' : ''}${pc.replaceAll('\\', '/')}`
    git(temp, 'clone', '-q', '--depth=1', url, shallow)
    for (const root of [path.join(pc, 'app'), linked, shallow]) {
      const { path: copy } = await prepare(root, snapshot)
      const nested = root.endsWith('app')
      expect(path.basename(copy)).toBe(nested ? 'app' : 'repo')
      expect(read(copy, nested ? 'main.ts' : 'app/main.ts')).toContain('changed')
      expect((await deviceResultPatch(copy)).id).toBe(snapshot.id)
    }
  })

  it('takes a commit no branch ends at', async () => {
    git(pc, 'commit', '-q', '--allow-empty', '-m', 'later')
    git(pc, 'commit', '-q', '--allow-empty', '-m', 'latest')
    const { path: copy } = await prepare(pc, await captureDeviceSnapshot(mac, []))
    expect(git(copy, 'log', '--format=%s').trim()).toBe('first')
  })
})

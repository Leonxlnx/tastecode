import { lstat, readlink, realpath } from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { staysOnThisComputer } from './network-links.js'

vi.mock('node:fs/promises', () => ({ lstat: vi.fn(), readlink: vi.fn(), realpath: vi.fn() }))

const asked: string[] = []

/** A disk that holds everything but `missing.png`, with these links on it and no real lookup. */
function disk(links: Record<string, string>) {
  vi.mocked(lstat).mockImplementation(async (file) => {
    asked.push(String(file))
    if (String(file).endsWith('missing.png')) {
      throw Object.assign(new Error('no such file'), { code: 'ENOENT' })
    }
    return { isSymbolicLink: () => Object.hasOwn(links, String(file)) } as never
  })
  vi.mocked(readlink).mockImplementation(async (file) => links[String(file)]! as never)
}

beforeEach(() => {
  asked.length = 0
  vi.mocked(realpath).mockImplementation(async (file) => String(file) as never)
})

describe.runIf(process.platform === 'win32')('links on Windows', () => {
  it.each([
    ['a file', { 'C:\\repo\\a.png': '\\\\host.example\\share\\a.png' }, 'C:\\repo\\a.png'],
    ['a folder', { 'C:\\repo\\docs': '\\\\host.example\\share\\' }, 'C:\\repo\\docs\\a.png'],
    ['a share itself', { 'C:\\repo\\docs': '\\\\host.example\\share' }, 'C:\\repo\\docs'],
    [
      'the long form',
      { 'C:\\repo\\a.png': '\\\\?\\UNC\\host.example\\share\\a.png' },
      'C:\\repo\\a.png',
    ],
    ['forward slashes', { 'C:\\repo\\a.png': '//host.example/share/a.png' }, 'C:/repo/a.png'],
    ['a device', { 'C:\\repo\\a.png': '\\\\.\\C:\\a.png' }, 'C:\\repo\\a.png'],
    ['a raw path', { 'C:\\repo\\a.png': '\\??\\UNC\\host.example\\a.png' }, 'C:\\repo\\a.png'],
    [
      'a link to a link',
      { 'C:\\repo\\a.png': 'docs\\b.png', 'C:\\repo\\docs': '\\\\host.example\\share' },
      'C:\\repo\\a.png',
    ],
  ])('refuses %s on the network without a look at it', async (_name, links, file) => {
    disk(links)
    expect(await staysOnThisComputer(file)).toBe(false)
    expect(await staysOnThisComputer(file, 'C:\\repo')).toBe(false)
    expect(asked.filter((at) => !at.startsWith('C:\\repo'))).toEqual([])
  })

  it.each([
    ['no link', {}, 'C:\\Users\\me\\OneDrive - Acme\\äöü\\a b.png'],
    ['a link beside it', { 'C:\\repo\\docs': '..\\shots' }, 'C:\\repo\\docs\\a.png'],
    ['a link to a mapped drive', { 'C:\\repo\\docs': 'Z:\\shots' }, 'C:\\repo\\docs\\a.png'],
    ['a link from the drive root', { 'C:\\repo\\docs': '\\net\\shots' }, 'C:\\repo\\docs\\a.png'],
    // Windows takes `docs\..` out of the path by its text, so the link is never followed.
    [
      'a link the path steps back from',
      { 'C:\\repo\\docs': '\\\\host.example\\share' },
      'C:\\repo\\docs\\..\\a.png',
    ],
  ])('accepts %s', async (_name, links, file) => {
    disk(links)
    expect(await staysOnThisComputer(file)).toBe(true)
  })

  it('leaves how the user reaches the opened folder to the user', async () => {
    disk({ 'C:\\work': '\\\\nas\\work', 'C:\\work\\site\\docs': '\\\\host.example\\share' })
    expect(await staysOnThisComputer('c:\\Work\\site\\a.png', 'C:\\work\\site')).toBe(true)
    expect(await staysOnThisComputer('C:\\work\\site\\docs\\a.png', 'C:\\work\\site')).toBe(false)
    expect(await staysOnThisComputer('C:\\work\\other\\a.png', 'C:\\work\\site')).toBe(false)

    disk({ '\\\\nas\\work\\site\\docs': 'img', '\\\\nas\\work\\site\\up': '\\\\nas\\other' })
    const site = '\\\\nas\\work\\site'
    expect(await staysOnThisComputer(`${site}\\docs\\a.png`, site)).toBe(true)
    expect(await staysOnThisComputer(`${site}\\up\\a.png`, site)).toBe(false)
    expect(await staysOnThisComputer('\\\\nas\\work\\site2\\a.png', site)).toBe(false)
  })
})

describe.runIf(process.platform !== 'win32')('links on macOS and Linux', () => {
  it.each([
    ['a file', { '/repo/a.png': '/net/host.example/share/a.png' }, '/repo/a.png'],
    ['a folder', { '/repo/docs': '/net/host.example' }, '/repo/docs/a.png'],
    ['a host itself', { '/repo/docs': '/net/host.example' }, '/repo/docs'],
    ['a relative link', { '/repo/docs': '../net' }, '/repo/docs/host.example/a.png'],
    [
      'a link to a link',
      { '/repo/a.png': 'docs/b.png', '/repo/docs': '/net/host.example' },
      '/repo/a.png',
    ],
    // The link is followed first and the step back comes after it.
    ['a link the path steps back from', { '/repo/docs': '/net/host.example/x' }, '/repo/docs/../a'],
  ])('refuses %s on the network without a look at it', async (_name, links, file) => {
    disk(links)
    expect(await staysOnThisComputer(file)).toBe(false)
    expect(await staysOnThisComputer(file, '/repo')).toBe(false)
    expect(asked.filter((at) => at.startsWith('/net'))).toEqual([])
  })

  it.each([
    ['no link', {}, '/Users/me/äöü/a b.png'],
    // On macOS the temporary folder is reached this way.
    ['a link in the root folder', { '/tmp': 'private/tmp' }, '/tmp/a.png'],
    ['a link beside it', { '/repo/docs': '../shots' }, '/repo/docs/a.png'],
    ['a link to a mounted drive', { '/repo/docs': '/Volumes/nas/shots' }, '/repo/docs/a.png'],
    ['a link followed by a step back', { '/repo/docs': '/shots/deep' }, '/repo/docs/../a.png'],
    ['a folder called net', { '/repo/docs': 'net' }, '/repo/docs/a.png'],
  ])('accepts %s', async (_name, links, file) => {
    disk(links)
    expect(await staysOnThisComputer(file)).toBe(true)
  })

  it('leaves how the user reaches the opened folder to the user', async () => {
    disk({ '/work': '/net/nas/work', '/net/nas/work/site/docs': '/net/host.example' })
    vi.mocked(realpath).mockImplementation(async () => '/net/nas/work/site' as never)
    expect(await staysOnThisComputer('/work/site/a.png', '/work/site')).toBe(true)
    expect(await staysOnThisComputer('/work/site/docs/a.png', '/work/site')).toBe(false)
    expect(await staysOnThisComputer('/work/other/a.png', '/work/site')).toBe(false)
  })
})

describe('any system', () => {
  const root = process.platform === 'win32' ? 'C:\\' : '/'

  it('gives up on links that go round in a circle', async () => {
    disk({ [`${root}a.png`]: 'b.png', [`${root}b.png`]: 'a.png' })
    expect(await staysOnThisComputer(`${root}a.png`)).toBe(false)
  })

  it('says so when the file does not exist', async () => {
    disk({ [`${root}a.png`]: 'missing.png' })
    await expect(staysOnThisComputer(`${root}a.png`)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

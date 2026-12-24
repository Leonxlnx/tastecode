import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsOnThisComputer,
  isNetworkOrDevicePath,
  type LookedAt,
  staysOnThisComputer,
  staysOnThisComputerSync,
} from './network-links.js'

/** A disk that holds everything but names with `missing`, with these links and real paths. */
const disk = vi.hoisted(() => {
  const state = {
    links: {} as Record<string, string>,
    real: {} as Record<string, string>,
    denied: '',
    asked: [] as string[],
  }
  const fail = (code: string) => {
    throw Object.assign(new Error(code), { code })
  }
  const lstat = (file: string) => {
    state.asked.push(file)
    if (file.includes('missing')) fail('ENOENT')
    if (file === state.denied) fail('EACCES')
    return { isSymbolicLink: () => Object.hasOwn(state.links, file) }
  }
  const readlink = (file: string) => state.links[file]!
  const realpath = (file: string) => state.real[file] ?? file
  return { state, lstat, readlink, realpath }
})

vi.mock('node:fs', () => ({
  existsSync: (file: string) => {
    disk.state.asked.push(file)
    return !file.includes('missing')
  },
  lstatSync: disk.lstat,
  readlinkSync: disk.readlink,
  realpathSync: { native: disk.realpath },
}))
vi.mock('node:fs/promises', () => ({
  lstat: async (file: string) => disk.lstat(file),
  readlink: async (file: string) => disk.readlink(file),
  realpath: async (file: string) => disk.realpath(file),
}))

function holds(links: Record<string, string>, real: Record<string, string> = {}) {
  Object.assign(disk.state, { links, real, denied: '', asked: [] })
}

/** What both forms say, which has to be the same. */
async function stays(file: string, opened?: string): Promise<boolean> {
  const answer = await staysOnThisComputer(file, opened)
  expect(staysOnThisComputerSync(file, opened), `${file} without waiting`).toBe(answer)
  return answer
}

beforeEach(() => holds({}))

describe('a path that names another computer or a device', () => {
  it.each([
    '\\\\host.example\\share\\a.png',
    '//host.example/share/a.png',
    '/\\host.example/share/a.png',
    '\\\\?\\UNC\\host.example\\share\\a.png',
    '\\\\.\\pipe\\name',
    '\\??\\UNC\\host.example\\share\\a.png',
    '/??/C:/a.png',
    '/net/host.example/a.png',
    '/NET/host.example/a.png',
    '/usr/../net/host.example/a.png',
    '/./net/host.example/a.png',
  ])('is one: %s', async (file) => {
    expect(isNetworkOrDevicePath(file)).toBe(true)
    expect(await stays(file)).toBe(false)
    expect(await stays(file, process.platform === 'win32' ? 'C:\\repo' : '/repo')).toBe(false)
    expect(disk.state.asked).toEqual([])
  })

  it.each(['C:\\a.png', 'C:/net/a.png', '/network/a.png', '/home/net/a.png', 'net/a.png', 'a?b'])(
    'is not one: %s',
    (file) => expect(isNetworkOrDevicePath(file)).toBe(false),
  )
})

describe.runIf(process.platform === 'win32')('links on Windows', () => {
  it.each([
    ['a file', { 'C:\\repo\\a.png': '\\\\host.example\\share\\a.png' }, 'C:\\repo\\a.png'],
    ['a folder', { 'C:\\repo\\docs': '\\\\host.example\\share\\' }, 'C:\\repo\\docs\\a.png'],
    [
      'a computer without a share',
      { 'C:\\repo\\docs': '\\\\host.example' },
      'C:\\repo\\docs\\share\\a.png',
    ],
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
    [
      'a link that steps back into one',
      { 'C:\\repo\\src\\a.png': '..\\docs\\b.png', 'C:\\repo\\docs': '\\\\host.example\\share' },
      'C:\\repo\\src\\a.png',
    ],
  ])('refuses %s on the network without a look at it', async (_name, links, file) => {
    holds(links)
    expect(await stays(file)).toBe(false)
    expect(await stays(file, 'C:\\repo')).toBe(false)
    expect(disk.state.asked.filter((at) => !at.startsWith('C:\\repo'))).toEqual([])
  })

  it.each([
    ['no link', {}, 'C:\\Users\\me\\OneDrive - Acme\\äöü\\a b.png'],
    ['a link beside it', { 'C:\\repo\\docs': '..\\shots' }, 'C:\\repo\\docs\\a.png'],
    ['a junction', { 'C:\\repo\\docs': 'D:\\shots\\' }, 'C:\\repo\\docs\\a.png'],
    ['a link to a mapped drive', { 'C:\\repo\\docs': 'Z:\\shots' }, 'C:\\repo\\docs\\a.png'],
    ['a link from the drive root', { 'C:\\repo\\docs': '\\net\\shots' }, 'C:\\repo\\docs\\a.png'],
    // Windows takes `docs\..` out of the path by its text, so the link is never followed.
    [
      'a link the path steps back from',
      { 'C:\\repo\\docs': '\\\\host.example\\share' },
      'C:\\repo\\docs\\..\\a.png',
    ],
  ])('accepts %s', async (_name, links, file) => {
    holds(links)
    expect(await stays(file)).toBe(true)
    expect(await stays(file, 'C:\\repo')).toBe(true)
  })

  it('leaves how the user reaches the opened folder to the user', async () => {
    holds(
      { 'C:\\work': '\\\\nas\\work', 'C:\\work\\site\\docs': '\\\\host.example\\share' },
      { 'C:\\work\\site': '\\\\nas\\work\\site' },
    )
    expect(await stays('c:\\Work\\site\\a.png', 'C:\\work\\site')).toBe(true)
    expect(await stays('C:\\work\\site\\docs\\a.png', 'C:\\work\\site')).toBe(false)
    // Without the project, nobody chose the link in front of it.
    expect(await stays('C:\\work\\site\\a.png')).toBe(false)
  })

  it('opens a project on a share, and its links to the same computer', async () => {
    const site = '\\\\nas\\work\\site'
    holds({
      [`${site}\\docs`]: 'img',
      [`${site}\\up`]: '\\\\NAS\\other',
      [`${site}\\long`]: '\\\\?\\UNC\\nas\\other\\deep',
      [`${site}\\away`]: '\\\\host.example\\share',
      '\\\\nas\\other\\deep\\again': '\\\\host.example\\share',
    })
    for (const file of ['a.png', 'docs\\a.png', 'up\\a.png', 'long\\a.png', '..\\site2\\a.png'])
      expect(await stays(`${site}\\${file}`, site), file).toBe(true)
    for (const file of ['away\\a.png', 'long\\again\\a.png'])
      expect(await stays(`${site}\\${file}`, site), file).toBe(false)
    expect(disk.state.asked.filter((at) => !at.toLowerCase().startsWith('\\\\nas\\'))).toEqual([])
  })

  it('knows the computer of a mapped drive', async () => {
    holds(
      { 'Z:\\site\\up': '\\\\nas\\other', 'Z:\\site\\away': '\\\\host.example\\share' },
      { 'Z:\\site': '\\\\nas\\work\\site' },
    )
    expect(await stays('Z:\\site\\a.png', 'Z:\\site')).toBe(true)
    expect(await stays('Z:\\site\\up\\a.png', 'Z:\\site')).toBe(true)
    expect(await stays('Z:\\site\\away\\a.png', 'Z:\\site')).toBe(false)
  })

  it('steps back from where the opened folder really lies', async () => {
    holds(
      { 'C:\\site\\up': '..\\docs', 'D:\\real\\docs': '\\\\host.example\\share' },
      { 'C:\\site': 'D:\\real\\site' },
    )
    expect(await stays('C:\\site\\up\\a.png', 'C:\\site')).toBe(false)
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
    holds(links)
    expect(await stays(file)).toBe(false)
    expect(await stays(file, '/repo')).toBe(false)
    expect(disk.state.asked.filter((at) => at.startsWith('/net/'))).toEqual([])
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
    holds(links)
    expect(await stays(file)).toBe(true)
    expect(await stays(file, '/repo')).toBe(true)
  })

  it('leaves how the user reaches the opened folder to the user', async () => {
    holds(
      { '/work': '/net/nas/work', '/work/site/docs': '/net/host.example/x', '/work/site/up': '..' },
      { '/work/site': '/net/nas/work/site' },
    )
    expect(await stays('/work/site/a.png', '/work/site')).toBe(true)
    expect(await stays('/work/site/up/other/a.png', '/work/site')).toBe(true)
    expect(await stays('/net/nas/work/site/a.png', '/work/site')).toBe(true)
    expect(await stays('/work/site/docs/a.png', '/work/site')).toBe(false)
    expect(await stays('/work/site/a.png')).toBe(false)
  })
})

describe('any system', () => {
  const root = process.platform === 'win32' ? 'C:\\' : '/'
  const sep = process.platform === 'win32' ? '\\' : '/'

  it('gives up on links that go round in a circle', async () => {
    holds({ [`${root}a.png`]: 'b.png', [`${root}b.png`]: 'a.png' })
    expect(await stays(`${root}a.png`)).toBe(false)
    holds({ [`${root}a.png`]: `${root}b.png`, [`${root}b.png`]: `${root}a.png` })
    expect(await stays(`${root}a.png`)).toBe(false)
  })

  it('lets a missing file and a link to one be missing', async () => {
    holds({ [`${root}a.png`]: 'missing.png' })
    expect(await stays(`${root}a.png`)).toBe(true)
    expect(await stays(`${root}missing${sep}deeper${sep}a.png`)).toBe(true)
  })

  it('fails like the system where a part of the path cannot be read', async () => {
    holds({})
    disk.state.denied = `${root}locked`
    const file = `${root}locked${sep}a.png`
    await expect(staysOnThisComputer(file)).rejects.toMatchObject({ code: 'EACCES' })
    expect(() => staysOnThisComputerSync(file)).toThrow('EACCES')
  })

  it('says whether a file is there, and that one on another computer is not', () => {
    const share = process.platform === 'win32' ? '\\\\host.example\\share' : '/net/host.example/x'
    holds({ [`${root}away`]: share })
    expect(existsOnThisComputer(`${root}a.png`)).toBe(true)
    expect(existsOnThisComputer(`${root}missing.png`)).toBe(false)
    disk.state.asked.length = 0
    expect(existsOnThisComputer(`${root}away${sep}a.png`)).toBe(false)
    expect(disk.state.asked).toEqual([`${root}away`])
    disk.state.denied = `${root}locked`
    expect(existsOnThisComputer(`${root}locked${sep}a.png`)).toBe(false)
  })

  it('looks at a folder once for a whole list of files', async () => {
    const looked: LookedAt = new Map()
    const folder = `${root}repo${sep}src`
    for (const name of ['a', 'b', 'c'])
      expect(await staysOnThisComputer(`${folder}${sep}${name}`, `${root}repo`, looked)).toBe(true)
    expect(disk.state.asked).toEqual([folder, ...['a', 'b', 'c'].map((n) => `${folder}${sep}${n}`)])
  })

  it('looks at each part once for files asked about at the same time, links too', async () => {
    const repo = `${root}repo`
    const packages = `${repo}${sep}store`
    const names = ['a', 'b', 'c']
    const link = (name: string) => `${repo}${sep}modules${sep}${name}`
    holds(Object.fromEntries(names.map((name) => [link(name), `..${sep}store${sep}${name}`])))
    const looked: LookedAt = new Map()
    const files = [...names, ...names].map((name) => link(name))
    const answers = files.map((file) => staysOnThisComputer(file, repo, looked))
    expect(await Promise.all(answers)).toEqual(files.map(() => true))
    expect(disk.state.asked.sort()).toEqual(
      [
        `${repo}${sep}modules`,
        packages,
        ...names.flatMap((name) => [link(name), `${packages}${sep}${name}`]),
      ].sort(),
    )
  })
})

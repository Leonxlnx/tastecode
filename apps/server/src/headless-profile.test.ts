import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeInvite } from './device-link-wire.js'
import { createDeviceLink } from './device-link.js'
import {
  hostFolder,
  hostKeys,
  HostProfileError,
  parseHostStart,
  prepareHostFolder,
  readHostConfig,
  saveHostConfig,
  type HostConfig,
} from './headless-profile.js'
import { generateNoiseKeyPair } from './phone-noise.js'

/** Modes and owners do not exist on Windows, and links need rights a tester may not have. */
const posix = it.skipIf(process.platform === 'win32')

let root: string
let folder: string

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'headless-profile-')))
  folder = path.join(root, 'home', 'host')
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const newKey = () => generateNoiseKeyPair().privateKey.toString('base64url')
const mode = (file: string) => statSync(file).mode & 0o777

function project(name: string): string {
  const directory = path.join(root, name)
  mkdirSync(directory, { recursive: true })
  return directory
}

function config(changes: Partial<HostConfig> = {}): HostConfig {
  return {
    address: '10.0.0.5',
    port: 4400,
    name: 'Build box',
    projects: [project('app')],
    ...changes,
  }
}

function network(entries: Record<string, string[]>): void {
  vi.spyOn(os, 'networkInterfaces').mockReturnValue(
    Object.fromEntries(
      Object.entries(entries).map(([name, addresses]) => [
        name,
        addresses.map((address) => ({
          address,
          netmask: '255.255.255.0',
          family: 'IPv4' as const,
          mac: '00:00:00:00:00:00',
          internal: address.startsWith('127.'),
          cidr: `${address}/24`,
        })),
      ]),
    ),
  )
}

describe('host folder', () => {
  it('is its own folder unless one is chosen', () => {
    const own = path.join(os.homedir(), '.syntax', 'host')
    expect(hostFolder({})).toBe(own)
    expect(hostFolder({ SYNTAX_HOST_HOME: '' })).toBe(own)
    expect(hostFolder({ HARNESS_DATA_DIR: root })).toBe(own)
    expect(hostFolder({ SYNTAX_HOST_HOME: 'somewhere' })).toBe(path.resolve('somewhere'))
  })

  posix('is made for its user only, and a wider one is refused as it is', () => {
    prepareHostFolder(folder)
    expect(mode(folder)).toBe(0o700)
    expect(mode(path.dirname(folder))).toBe(0o700)
    prepareHostFolder(folder)

    chmodSync(folder, 0o750)
    expect(() => prepareHostFolder(folder)).toThrow(/Other users can open/)
    expect(() => hostKeys(folder).get()).toThrow(HostProfileError)
    expect(() => readHostConfig(folder)).toThrow(HostProfileError)
    expect(mode(folder)).toBe(0o750)
  })

  posix('is refused when it is a link', () => {
    const target = project('target')
    chmodSync(target, 0o700)
    symlinkSync(target, path.join(root, 'link'))
    const link = path.join(root, 'link')
    for (const given of [link, link + path.sep]) {
      expect(() => hostKeys(given).set(newKey())).toThrow(/not a file or a link/)
      expect(() => saveHostConfig(given, config())).toThrow(/not a file or a link/)
    }
    expect(readdirSync(target)).toEqual([])
  })

  posix('is refused when another user owns it', () => {
    prepareHostFolder(folder)
    vi.spyOn(process, 'getuid').mockReturnValue(statSync(folder).uid + 1)
    expect(() => prepareHostFolder(folder)).toThrow(/belongs to another user/)
  })
})

describe('host key', () => {
  it('is missing until it is set, and then stays', () => {
    const key = newKey()
    expect(hostKeys(folder).get()).toBeUndefined()
    hostKeys(folder).set(key)
    expect(hostKeys(folder).get()).toBe(key)
    if (process.platform !== 'win32') expect(mode(path.join(folder, 'device.key'))).toBe(0o600)
  })

  it('is never replaced, not even by a start that saw none', () => {
    const [first, second] = [newKey(), newKey()]
    const late = hostKeys(folder)
    expect(late.get()).toBeUndefined()
    hostKeys(folder).set(first)
    expect(() => late.set(second)).toThrow(/was not replaced/)
    expect(late.get()).toBe(first)
  })

  it('is an error when damaged, and no error shows it', () => {
    const key = newKey()
    hostKeys(folder).set(key)
    const file = path.join(folder, 'device.key')
    for (const damaged of ['', key.slice(0, -1), `${key}\n`, `${key}A`, '*'.repeat(43)]) {
      writeFileSync(file, damaged)
      let message = ''
      try {
        hostKeys(folder).get()
      } catch (error) {
        message = String(error)
      }
      expect(message).toContain('is damaged')
      expect(message).not.toContain(key.slice(0, 20))
      expect(readFileSync(file, 'utf8')).toBe(damaged)
    }
    rmSync(file)
    expect(() => hostKeys(folder).set(key.slice(1))).toThrow('This is not a device key.')
    expect(hostKeys(folder).get()).toBeUndefined()
  })

  posix('is refused when others can read it or it is a link', () => {
    const file = path.join(folder, 'device.key')
    hostKeys(folder).set(newKey())
    chmodSync(file, 0o640)
    expect(() => hostKeys(folder).get()).toThrow(/Other users can open/)

    chmodSync(file, 0o600)
    renameSync(file, path.join(root, 'elsewhere'))
    symlinkSync(path.join(root, 'elsewhere'), file)
    expect(() => hostKeys(folder).get()).toThrow(/not a folder or a link/)

    rmSync(file)
    symlinkSync(path.join(root, 'nowhere'), file)
    expect(() => hostKeys(folder).set(newKey())).toThrow(/was not replaced/)
    expect(readdirSync(root)).not.toContain('nowhere')
  })

  it('gives a device link the same identity after a restart', async () => {
    const identity = async () => {
      const link = createDeviceLink({
        read: () => undefined,
        write: () => undefined,
        keys: hostKeys(folder),
        label: 'Build box',
        onRequest: async () => undefined,
        onChange: () => undefined,
      })
      try {
        await link.listen('127.0.0.1', 0)
        return decodeInvite(link.invite()).publicKey
      } finally {
        await link.close()
      }
    }
    const first = await identity()
    expect(await identity()).toBe(first)

    writeFileSync(path.join(folder, 'device.key'), 'damaged')
    await expect(identity()).rejects.toThrow(/is damaged/)
  })
})

describe('host settings', () => {
  it('come back as saved, and saving again replaces them', () => {
    expect(readHostConfig(folder)).toBeUndefined()
    saveHostConfig(folder, config())
    saveHostConfig(folder, config({ port: 4500 }))
    expect(readHostConfig(folder)).toEqual(config({ port: 4500 }))
    expect(readdirSync(folder)).toEqual(['host.json'])
    if (process.platform !== 'win32') expect(mode(path.join(folder, 'host.json'))).toBe(0o600)
  })

  it.each([
    ['a public address', { address: '8.8.8.8' }],
    ['every address', { address: '0.0.0.0' }],
    ['port 0', { port: 0 }],
    ['a name with a direction character', { name: 'Build\u202ebox' }],
    ['no projects', { projects: [] }],
    ['a relative project', { projects: ['app'] }],
    ['too many projects', { projects: Array.from({ length: 33 }, () => os.homedir()) }],
  ])('are refused with %s, saved or read', (_what, changes) => {
    expect(() => saveHostConfig(folder, config(changes))).toThrow(HostProfileError)
    prepareHostFolder(folder)
    writeFileSync(path.join(folder, 'host.json'), JSON.stringify(config(changes)), { mode: 0o600 })
    expect(() => readHostConfig(folder)).toThrow(/are not valid/)
  })

  it('are an error when they are not JSON, without quoting them', () => {
    prepareHostFolder(folder)
    writeFileSync(path.join(folder, 'host.json'), 'private words', { mode: 0o600 })
    expect(() => readHostConfig(folder)).toThrow(/^(?!.*private words).*are not valid/)
  })
})

describe('host start arguments', () => {
  it('fall back to this computer and the current folder', () => {
    network({ lo0: ['127.0.0.1'] })
    vi.spyOn(os, 'hostname').mockReturnValue('build-box')
    const app = project('app')
    vi.spyOn(process, 'cwd').mockReturnValue(app)
    expect(parseHostStart([])).toEqual({
      config: { address: '127.0.0.1', port: 4319, name: 'build-box', projects: [app] },
      invite: false,
      allowControl: false,
    })
  })

  it('are all taken', () => {
    const [app, site] = [project('app'), project('site')]
    expect(
      parseHostStart(
        [
          ['--listen', '192.168.1.9', '--port', '65535', '--name', ' Büro PC '],
          ['--project', app, '--invite', '--project', site, '--project', app + path.sep],
          ['--allow-control'],
        ].flat(),
      ),
    ).toEqual({
      config: { address: '192.168.1.9', port: 65_535, name: 'Büro PC', projects: [app, site] },
      invite: true,
      allowControl: true,
    })
  })

  it('change only what they name of the saved settings', () => {
    network({ en0: ['192.168.1.9'] })
    const saved = config()
    const site = project('site')
    expect(parseHostStart([], saved).config).toEqual(saved)
    expect(parseHostStart(['--port', '4500'], saved).config).toEqual({ ...saved, port: 4500 })
    expect(parseHostStart(['--project', site], saved).config.projects).toEqual([site])
    expect(parseHostStart(['--listen', 'auto'], saved).config).toEqual({
      ...saved,
      address: '192.168.1.9',
      auto: true,
    })
  })

  it('follow the network from then on, also when started before it is up', () => {
    network({ lo: ['127.0.0.1'], en0: ['192.168.1.9'] })
    const first = parseHostStart(['--project', project('app')]).config
    expect(first).toMatchObject({ address: '192.168.1.9', auto: true })
    network({ lo: ['127.0.0.1'] })
    expect(parseHostStart([], first).config).toEqual(first)
    // One address chosen by hand is that one alone.
    const fixed = parseHostStart(['--listen', '192.168.1.9'], first).config
    expect(fixed.auto).toBeUndefined()
  })

  it.each([
    [{ lo: ['127.0.0.1'], eth0: ['192.168.1.9'], tailscale0: ['100.101.1.2'] }, '100.101.1.2'],
    [{ lo: ['127.0.0.1'], eth0: ['203.0.113.4'], eth1: ['10.1.2.3'] }, '10.1.2.3'],
    [{ docker0: ['172.17.0.1'], 'br-1f2e': ['172.18.0.1'], br0: ['192.168.1.9'] }, '192.168.1.9'],
    [{ eth0: ['203.0.113.4'], docker0: ['172.17.0.1'] }, '127.0.0.1'],
  ])('pick an address another computer can reach: %j', (interfaces, address) => {
    network(interfaces)
    expect(parseHostStart(['--project', project('app')]).config.address).toBe(address)
  })

  it.each([
    [['--verbose'], 'Unknown argument: --verbose'],
    [['start'], 'Unknown argument: start'],
    [[''], 'Unknown argument: (empty)'],
    [['--port=4400'], 'Unknown argument: --port=4400'],
    [['--port', '1', '--port', '1'], '--port may only be given once.'],
    [['--invite', '--invite'], '--invite may only be given once.'],
    [['--project'], '--project needs a project folder.'],
    [['--project', ''], '--project needs a project folder.'],
    [['--name', ' '], '--name needs'],
    [['--name', '--invite'], '--name needs'],
    [['--name', 'a'.repeat(81)], '--name needs'],
    [['--name', 'a\u001b[2Jb'], '--name needs'],
    [['--port', '0'], '--port needs'],
    [['--port', '65536'], '--port needs'],
    [['--port', '1e3'], '--port needs'],
    [['--listen', '0.0.0.0'], '--listen needs'],
    [['--listen', '8.8.8.8'], '--listen needs'],
    [['--listen', 'localhost'], '--listen needs'],
  ])('refuse %j', (args, message) => {
    expect(() => parseHostStart(args, config())).toThrow(message)
  })

  it('refuse a project that is not a folder, and too many', () => {
    writeFileSync(path.join(root, 'file'), '')
    for (const name of ['file', 'missing'])
      expect(() => parseHostStart(['--project', path.join(root, name)])).toThrow(/does not exist/)

    const many = Array.from({ length: 33 }, (_, index) => ['--project', project(`p${index}`)])
    expect(() => parseHostStart(many.flat())).toThrow('A host can share up to 32 projects.')
    expect(parseHostStart(many.slice(1).flat()).config.projects).toHaveLength(32)
  })

  it('refuse to start when a saved project is gone', () => {
    const saved = config({ projects: [project('app'), project('site')] })
    rmSync(path.join(root, 'site'), { recursive: true })
    expect(() => parseHostStart(['--invite'], saved)).toThrow(/does not exist/)
    expect(parseHostStart(['--project', project('app')], saved).config.projects).toHaveLength(1)
  })

  posix('store where a link leads, and refuse one put in its place later', () => {
    const app = project('app')
    const link = path.join(root, 'link')
    symlinkSync(app, link)
    const { config: saved } = parseHostStart(['--project', link])
    expect(saved.projects).toEqual([app])

    renameSync(app, path.join(root, 'moved'))
    symlinkSync(project('other'), app)
    expect(() => parseHostStart([], saved)).toThrow(/now leads to another folder/)
  })
})

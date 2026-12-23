import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { access, chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import electronUpdater, { type AppUpdater, type CancellationToken } from 'electron-updater'
import type { DownloadUpdateOptions } from 'electron-updater/out/AppUpdater.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReleaseFetch } from './github-release-provider.js'
import { InvalidUpdateError } from './update-validation.js'

const mocks = vi.hoisted(() => ({ prepare: vi.fn() }))
vi.mock('electron-updater/out/electronHttpExecutor.js', () => ({
  ElectronHttpExecutor: class {},
}))
vi.mock('./dmg-update.js', () => ({ prepareDmgUpdate: mocks.prepare }))
import {
  callOffDownload,
  downloadRelease,
  ExeUpdater,
  installOnce,
  type ReleaseDownloads,
} from './release-updater.js'

const bytes = Buffer.from('trusted installer fixture')
const sha256 = createHash('sha256').update(bytes).digest('hex')
let downloads: ReleaseDownloads
let fetchAsset: ReturnType<typeof vi.fn<ReleaseFetch>>
const stored = (extension: string) => path.join(downloads.directory, `${sha256}.${extension}`)

function options(extension = 'exe'): DownloadUpdateOptions {
  const token = Object.assign(new EventEmitter(), { cancelled: false })
  return {
    updateInfoAndProvider: {
      info: {
        version: '0.1.0-beta.8',
        files: [],
        path: '',
        sha512: '',
        releaseDate: '2026-09-20T00:00:00Z',
        asset: {
          name: `TasteCode-0.1.0-beta.8-${extension === 'exe' ? 'win-x64.exe' : 'mac-arm64.dmg'}`,
          browser_download_url:
            'https://github.com/Leonxlnx/tastecode/releases/download/v0.1.0-beta.8/fixture',
          digest: `sha256:${sha256}`,
          size: bytes.length,
          state: 'uploaded',
        },
      },
      provider: {},
    },
    cancellationToken: token,
    requestHeaders: {},
    disableDifferentialDownload: false,
    disableWebInstaller: true,
  } as unknown as DownloadUpdateOptions
}
const updater = { emit: vi.fn() } as unknown as AppUpdater

beforeEach(async () => {
  fetchAsset = vi.fn<ReleaseFetch>(async () => new Response(bytes))
  downloads = {
    fetch: fetchAsset,
    directory: await mkdtemp(path.join(os.tmpdir(), 'tastecode-release-')),
  }
  mocks.prepare.mockImplementation(async (_dmg, directory) => {
    const zip = path.join(directory, 'update.zip')
    await writeFile(zip, 'prepared zip')
    return zip
  })
})
afterEach(async () => {
  vi.resetAllMocks()
  await chmod(downloads.directory, 0o700).catch(() => {})
  await rm(downloads.directory, { recursive: true, force: true })
})

describe('release download and installation', () => {
  it('verifies the EXE before handing exact bytes to the native installer', async () => {
    const install = vi.fn(async (prepared: DownloadUpdateOptions) => {
      const info = prepared.updateInfoAndProvider.info
      const file = prepared.updateInfoAndProvider.provider.resolveFiles(info)[0]!
      expect(Buffer.from(await (await fetch(file.url)).arrayBuffer())).toEqual(bytes)
      expect(file.info.sha512).toBe(createHash('sha512').update(bytes).digest('base64'))
      expect(prepared.disableDifferentialDownload).toBe(true)
      return ['native-cache/update.exe']
    })
    await expect(downloadRelease(updater, options(), install, downloads)).resolves.toEqual([
      'native-cache/update.exe',
    ])
    expect(fetchAsset).toHaveBeenCalledWith(
      'https://github.com/Leonxlnx/tastecode/releases/download/v0.1.0-beta.8/fixture',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(updater.emit).toHaveBeenCalledWith(
      'download-progress',
      expect.objectContaining({ percent: 100 }),
    )
    expect(mocks.prepare).not.toHaveBeenCalled()
    // Kept until this version is installed: it may be handed over again after a restart.
    expect(await readFile(stored('exe'))).toEqual(bytes)
  })

  it('reports every byte present when an earlier attempt already fetched them all', async () => {
    await writeFile(stored('exe'), bytes)
    await downloadRelease(updater, options(), async () => [], downloads)
    expect(fetchAsset).not.toHaveBeenCalled()
    expect(updater.emit).toHaveBeenCalledWith(
      'download-progress',
      expect.objectContaining({ percent: 100, transferred: bytes.length }),
    )
  })

  it('turns a verified DMG into a local ZIP for the normal native installer', async () => {
    await downloadRelease(
      updater,
      options('dmg'),
      async (prepared) => {
        const info = prepared.updateInfoAndProvider.info
        expect(info.path).toMatch(/\.zip$/)
        expect(await (await fetch(info.path)).text()).toBe('prepared zip')
        return []
      },
      downloads,
    )
    expect(mocks.prepare).toHaveBeenCalledWith(
      stored('dmg'),
      expect.any(String),
      '0.1.0-beta.8',
      expect.any(AbortSignal),
    )
  })

  it('does not install corrupt bytes and removes them', async () => {
    fetchAsset.mockImplementation(async () => new Response(Buffer.alloc(bytes.length)))
    const install = vi.fn()
    await expect(downloadRelease(updater, options(), install, downloads)).rejects.toThrow(
      /hash or size/,
    )
    expect(install).not.toHaveBeenCalled()
    expect(mocks.prepare).not.toHaveBeenCalled()
    await expect(access(stored('exe'))).rejects.toThrow()
  })

  it('keeps a short download to continue later instead of installing it', async () => {
    const input = options()
    Object.assign((input.updateInfoAndProvider.info as unknown as { asset: object }).asset, {
      size: bytes.length + 1,
    })
    const install = vi.fn()
    await expect(downloadRelease(updater, input, install, downloads)).rejects.toThrow(
      /stopped before it finished/,
    )
    expect(install).not.toHaveBeenCalled()
    await expect(access(stored('exe'))).resolves.toBeUndefined()
  })

  it('propagates a native signature rejection and cleans up', async () => {
    await expect(
      downloadRelease(
        updater,
        options(),
        async () => {
          throw new Error('Native signature mismatch')
        },
        downloads,
      ),
    ).rejects.toThrow(/signature mismatch/)
    await expect(access(stored('exe'))).rejects.toThrow()
  })

  it.each(['ENOSPC', 'EDQUOT', 'EBUSY', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'EIO'])(
    'keeps verified bytes after a native copy fails with %s and retries without fetching',
    async (code) => {
      const error = Object.assign(new Error(`${code}: could not copy the installer`), { code })
      const install = vi.fn(async () => {
        throw error
      })
      await expect(downloadRelease(updater, options(), install, downloads)).rejects.toBe(error)
      expect(await readFile(stored('exe'))).toEqual(bytes)

      await downloadRelease(updater, options(), async () => ['native-cache/update.exe'], downloads)
      expect(fetchAsset).toHaveBeenCalledOnce()
    },
  )

  it.each([
    ['a filesystem code', { code: 'ENOSPC' }],
    // execFile reports a failed ditto with its numeric exit status.
    ['a subprocess exit status', { code: 1, killed: false, signal: null, cmd: '/usr/bin/ditto' }],
  ])('keeps verified bytes after DMG preparation fails with %s', async (_name, shape) => {
    const error = Object.assign(new Error('could not create the prepared ZIP'), shape)
    mocks.prepare.mockRejectedValueOnce(error)
    const install = vi.fn(async () => [])

    await expect(downloadRelease(updater, options('dmg'), install, downloads)).rejects.toBe(error)
    expect(install).not.toHaveBeenCalled()
    expect(await readFile(stored('dmg'))).toEqual(bytes)
    await downloadRelease(updater, options('dmg'), install, downloads)
    expect(fetchAsset).toHaveBeenCalledOnce()
    expect(install).toHaveBeenCalledOnce()
  })

  it('still removes a package rejected by the native signature check', async () => {
    const error = Object.assign(new Error('The installer is not signed by the application owner'), {
      code: 'ERR_UPDATER_INVALID_SIGNATURE',
    })
    await expect(
      downloadRelease(updater, options(), async () => Promise.reject(error), downloads),
    ).rejects.toBe(error)
    await expect(access(stored('exe'))).rejects.toThrow()
  })

  it('still removes a DMG containing the wrong app', async () => {
    mocks.prepare.mockRejectedValueOnce(new InvalidUpdateError('The DMG contains a different app.'))
    const install = vi.fn()
    await expect(downloadRelease(updater, options('dmg'), install, downloads)).rejects.toThrow(
      'The DMG contains a different app.',
    )
    expect(install).not.toHaveBeenCalled()
    await expect(access(stored('dmg'))).rejects.toThrow()
  })

  it('passes cancellation into DMG preparation and keeps the verified bytes', async () => {
    const input = options('dmg')
    mocks.prepare.mockImplementation(async (_dmg, directory, _version, signal) => {
      input.cancellationToken.emit('cancel')
      expect(signal.aborted).toBe(true)
      return path.join(directory, 'update.zip')
    })
    const install = vi.fn()
    await expect(downloadRelease(updater, input, install, downloads)).rejects.toThrow(/cancelled/)
    expect(install).not.toHaveBeenCalled()
    expect(input.cancellationToken.listenerCount('cancel')).toBe(0)
    // Quitting mid-update must not cost the next launch another full download.
    await expect(access(stored('dmg'))).resolves.toBeUndefined()
  })

  it.each([
    ['ditto could not create archive', 'dmg'],
    ['hdiutil could not attach: resource busy', 'dmg'],
    ['codesign timed out', 'dmg'],
    ['Squirrel failed to prepare update', 'exe'],
    ['Native updater timed out', 'exe'],
  ])('retains verified bytes after %s and retries without downloading', async (message, ext) => {
    const error = new Error(message)
    const install = vi.fn(async () => [])
    if (ext === 'dmg') mocks.prepare.mockRejectedValueOnce(error)
    else install.mockRejectedValueOnce(error)
    await expect(downloadRelease(updater, options(ext), install, downloads)).rejects.toBe(error)
    expect(await readFile(stored(ext))).toEqual(bytes)
    await downloadRelease(updater, options(ext), install, downloads)
    expect(fetchAsset).toHaveBeenCalledOnce()
  })

  it('fetches an update once, also when the app starts again before it is installed', async () => {
    const install = vi.fn(async () => ['native-cache/update.exe'])
    // The first run hands it over; the person quits without installing and starts again.
    await downloadRelease(updater, options(), install, downloads)
    await downloadRelease(updater, options(), install, downloads)
    expect(install).toHaveBeenCalledTimes(2)
    expect(fetchAsset).toHaveBeenCalledOnce()
  })

  it('reports a cancelled download as cancelled', async () => {
    const input = options()
    fetchAsset.mockImplementation(async (_url, init) => {
      input.cancellationToken.emit('cancel')
      throw init!.signal!.reason
    })
    await expect(downloadRelease(updater, input, vi.fn(), downloads)).rejects.toThrow(
      'Update download was cancelled.',
    )
  })
})

describe('a newer update on Windows while one is ready', () => {
  const older = Buffer.from('installer of 0.6.1')
  const newer = Buffer.from('installer of 0.6.2')
  let base: string
  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'tastecode-updater-'))
  })
  afterEach(() => rm(base, { recursive: true, force: true, maxRetries: 3 }))

  /** electron-updater's own Windows updater, with a copy that can be held in the middle. */
  async function windows() {
    const config = path.join(base, 'app-update.yml')
    await writeFile(config, 'updaterCacheDirName: updates\n')
    const exe = new ExeUpdater(null, downloads, {
      version: '0.6.0',
      name: 'app',
      isPackaged: true,
      appUpdateConfigPath: config,
      userDataPath: base,
      baseCachePath: base,
      whenReady: async () => {},
      relaunch: () => {},
      quit: () => {},
      onQuit: () => {},
    })
    exe.logger = null
    const copy = { begun: vi.fn(), goesOn: Promise.resolve() }
    Reflect.set(exe, 'httpExecutor', {
      download: (url: URL, file: string, { cancellationToken }: { cancellationToken: Token }) =>
        cancellationToken.createPromise<void>((resolve, reject) => {
          const write = async () => {
            await writeFile(file, 'half')
            copy.begun()
            await copy.goesOn
            await writeFile(file, Buffer.from(await (await fetch(url)).arrayBuffer()))
          }
          write().then(resolve, reject)
        }),
    })
    const get = (version: string, content: Buffer) => {
      const { updateInfoAndProvider } = options()
      const info = updateInfoAndProvider.info as unknown as { asset: object }
      fetchAsset.mockImplementationOnce(async () => new Response(new Uint8Array(content)))
      Reflect.set(exe, 'updateInfoAndProvider', {
        info: {
          ...info,
          version,
          asset: {
            ...info.asset,
            size: content.length,
            digest: `sha256:${createHash('sha256').update(content).digest('hex')}`,
          },
        },
        provider: {},
      })
      return exe.downloadUpdate(new electronUpdater.CancellationToken())
    }
    const installer = () => readFile(Reflect.get(exe, 'installerPath') as string)
    return { exe, copy, get, installer }
  }
  type Token = CancellationToken

  it('leaves one to install when it is called off as the newer one is put in its place', async () => {
    const { exe, copy, get, installer } = await windows()
    await get('0.6.1', older)
    expect(exe.installProblem()).toBeUndefined()

    let goOn!: () => void
    copy.goesOn = new Promise((resolve) => (goOn = resolve))
    copy.begun.mockClear()
    const coming = get('0.6.2', newer)
    await vi.waitFor(() => expect(copy.begun).toHaveBeenCalled(), 10_000)
    callOffDownload(exe)
    expect(exe.installProblem()).toBeUndefined()
    expect(await installer()).toEqual(older)
    goOn()
    await coming
    expect(await installer()).toEqual(newer)
  })

  it('stops while the newer one is still fetched, and keeps the ready one', async () => {
    const { exe, get, installer } = await windows()
    await get('0.6.1', older)
    const coming = get('0.6.2', newer)
    callOffDownload(exe)
    await expect(coming).rejects.toThrow(/cancelled/)
    expect(await installer()).toEqual(older)
  })

  it('stops the copy when nothing was ready before', async () => {
    const { exe, copy, get } = await windows()
    copy.goesOn = new Promise(() => {})
    const coming = get('0.6.1', older)
    await vi.waitFor(() => expect(copy.begun).toHaveBeenCalled(), 10_000)
    callOffDownload(exe)
    await expect(coming).rejects.toThrow(/cancelled/)
    expect(exe.installProblem()).toBeDefined()
  })
})

describe('installing on macOS', () => {
  /** What electron-updater does while Squirrel does not hold the update yet. */
  function mac() {
    const native = new EventEmitter()
    const quit = vi.fn()
    const own = vi.fn()
    native.on('update-downloaded', own)
    native.on('error', () => {})
    return { native, quit, own, click: () => native.on('update-downloaded', quit) }
  }

  it('quits for the update once Squirrel has it', () => {
    const { native, quit, click } = mac()
    installOnce(native, click)
    native.emit('update-downloaded')
    expect(quit).toHaveBeenCalledOnce()
  })

  it('does not quit by itself when the update is fetched again after a failure', () => {
    const { native, quit, own, click } = mac()
    installOnce(native, click)
    native.emit('error', new Error('Cannot update while running on a read-only volume.'))
    // The hourly check downloads it again; nobody pressed Update.
    native.emit('update-downloaded')
    expect(quit).not.toHaveBeenCalled()
    expect(own).toHaveBeenCalledOnce()
    // Update pressed again works as the first time.
    installOnce(native, click)
    native.emit('update-downloaded')
    expect(quit).toHaveBeenCalledOnce()
  })
})

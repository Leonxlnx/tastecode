import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gt, SemVer } from 'semver'
import type { AppUpdater, UpdateInfo } from 'electron-updater'
import type { DownloadUpdateOptions } from 'electron-updater/out/AppUpdater.js'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppUpdateController, type UpdateClient } from './app-updater.js'
import { GitHubReleaseProvider, type ReleaseFetch } from './github-release-provider.js'
import { previewFeedFor } from './preview-channel.js'

vi.mock('electron-updater/out/electronHttpExecutor.js', () => ({
  ElectronHttpExecutor: class {},
}))
import { downloadRelease } from './release-updater.js'

const TOKEN = `gho_${'s'.repeat(36)}`
const PREVIEW = 'Leonxlnx/tastecode-preview'
const API = 'https://api.github.com'
const SIGNED = 'https://release-assets.githubusercontent.com/signed/asset?sig=abc'
const bytes = Buffer.from('preview installer fixture')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const target = `win-${process.arch}`

function previewRelease(version: string, repository = PREVIEW) {
  const name = `TasteCode-${version}-${target}.exe`
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    published_at: '2026-12-21T20:00:00Z',
    assets: [
      {
        name,
        state: 'uploaded',
        size: bytes.length,
        digest: `sha256:${sha256}`,
        url: `${API}/repos/${repository}/releases/assets/4242`,
        browser_download_url: `https://github.com/${repository}/releases/download/v${version}/${name}`,
      },
      { name: 'latest.yml', state: 'uploaded' },
    ],
  }
}

function publicFeed(...tags: string[]) {
  const entries = tags.map(
    (tag) =>
      `<entry><link rel="alternate" type="text/html" href="https://github.com/Leonxlnx/tastecode/releases/tag/${tag}"/></entry>`,
  )
  return `<feed>${entries.join('')}</feed>`
}

/** The public feed of today: release v0.5.1 is the newest and the only one. */
function publicFetch() {
  return vi.fn<ReleaseFetch>(async (url) => {
    if (url === 'https://github.com/Leonxlnx/tastecode/releases.atom')
      return new Response(publicFeed('v0.5.1', 'v0.5.0'))
    if (url === 'https://api.github.com/repos/Leonxlnx/tastecode/releases/tags/v0.5.1') {
      const release = previewRelease('0.5.1', 'Leonxlnx/tastecode')
      return Response.json(release)
    }
    if (
      url === SIGNED ||
      url.startsWith('https://github.com/Leonxlnx/tastecode/releases/download/')
    )
      return new Response(bytes)
    throw new Error(`Unexpected public request: ${url}`)
  })
}

function privateFetch(answer: () => Response | Promise<Response>) {
  return vi.fn<ReleaseFetch>(async (url) => {
    if (url === `${API}/repos/${PREVIEW}/releases?per_page=100&page=1`) return answer()
    if (url === `${API}/repos/${PREVIEW}/releases/assets/4242`)
      return new Response(null, { status: 302, headers: { location: SIGNED } })
    throw new Error(`Unexpected private request: ${url}`)
  })
}

function provider(options: {
  installed: string
  fetch: ReleaseFetch
  previewFetch: ReleaseFetch
  edition: 'dev' | 'release'
  token?: string | undefined
  platform?: 'darwin' | 'win32'
}) {
  const readToken = vi.fn(async () => options.token)
  const preview = previewFeedFor(options.edition, readToken)
  const instance = new GitHubReleaseProvider(
    {
      provider: 'custom',
      fetch: options.fetch,
      previewFetch: options.previewFetch,
      ...(preview ? { preview } : {}),
    },
    { currentVersion: new SemVer(options.installed) } as AppUpdater,
    {
      platform: options.platform ?? 'win32',
      isUseMultipleRangeRequest: false,
    } as unknown as ProviderRuntimeOptions,
  )
  return { instance, readToken }
}

/** Every header a fake fetch was given, keyed by the URL it went to. */
function authorizedUrls(...fakes: ReturnType<typeof vi.fn<ReleaseFetch>>[]) {
  return fakes.flatMap((fake) =>
    fake.mock.calls
      .filter(([, init]) => JSON.stringify(init?.headers ?? {}).includes(TOKEN))
      .map(([url]) => url),
  )
}

describe('the private preview channel', () => {
  it('offers a newer preview build from the private feed to a developer build', async () => {
    const pub = publicFetch()
    const priv = privateFetch(() =>
      Response.json([previewRelease('0.6.1'), previewRelease('0.6.2'), previewRelease('0.6.0')]),
    )
    const { instance } = provider({
      installed: '0.6.1',
      fetch: pub,
      previewFetch: priv,
      edition: 'dev',
      token: TOKEN,
    })
    const info = await instance.getLatestVersion()
    expect(info.version).toBe('0.6.2')
    expect(info).toMatchObject({ previewAsset: `${API}/repos/${PREVIEW}/releases/assets/4242` })
    expect(pub).not.toHaveBeenCalled()
    expect(priv.mock.calls[0]![1]).toMatchObject({
      headers: { Authorization: `Bearer ${TOKEN}` },
      redirect: 'error',
    })
    // The answer travels into electron-updater's events and the app's state.
    expect(JSON.stringify(info)).not.toContain(TOKEN)
    expect(JSON.stringify(instance)).not.toContain(TOKEN)
  })

  it('downloads the preview asset with the token only on the API request', async () => {
    const pub = publicFetch()
    const priv = privateFetch(() => Response.json([previewRelease('0.6.2')]))
    const { instance } = provider({
      installed: '0.6.1',
      fetch: pub,
      previewFetch: priv,
      edition: 'dev',
      token: TOKEN,
    })
    const info = await instance.getLatestVersion()
    const directory = await mkdtemp(path.join(os.tmpdir(), 'tastecode-preview-'))
    try {
      const cancellationToken = Object.assign(new EventEmitter(), { cancelled: false })
      const install = vi.fn(async () => ['native-cache/update.exe'])
      await expect(
        downloadRelease(
          { emit: vi.fn() } as unknown as AppUpdater,
          {
            updateInfoAndProvider: { info, provider: instance },
            cancellationToken,
            requestHeaders: {},
            disableDifferentialDownload: false,
            disableWebInstaller: true,
          } as unknown as DownloadUpdateOptions,
          install,
          { fetch: pub, directory },
        ),
      ).resolves.toEqual(['native-cache/update.exe'])
      expect(install).toHaveBeenCalled()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
    expect(priv).toHaveBeenCalledWith(
      `${API}/repos/${PREVIEW}/releases/assets/4242`,
      expect.objectContaining({ redirect: 'manual' }),
    )
    // The signed storage address is fetched through the normal session, without the token.
    expect(pub).toHaveBeenCalledWith(SIGNED, expect.anything())
    expect(authorizedUrls(pub)).toEqual([])
    for (const url of authorizedUrls(priv))
      expect(url.startsWith(`${API}/repos/${PREVIEW}/`)).toBe(true)
  })

  it('offers nothing and does not ask the public feed when the preview build is current', async () => {
    const pub = publicFetch()
    const priv = privateFetch(() => Response.json([previewRelease('0.6.1')]))
    const { instance } = provider({
      installed: '0.6.1',
      fetch: pub,
      previewFetch: priv,
      edition: 'dev',
      token: TOKEN,
    })
    expect((await instance.getLatestVersion()).version).toBe('0.6.1')
    expect(pub).not.toHaveBeenCalled()
  })

  it('never offers the older public release once the private feed has answered', async () => {
    const pub = publicFetch()
    const priv = privateFetch(() => Response.json([previewRelease('0.5.0')]))
    const { instance } = provider({
      installed: '0.4.0',
      fetch: pub,
      previewFetch: priv,
      edition: 'dev',
      token: TOKEN,
    })
    // 0.5.1 is public and newer than the installed 0.4.0, but the private feed decided.
    expect((await instance.getLatestVersion()).version).toBe('0.5.0')
    expect(pub).not.toHaveBeenCalled()
  })

  it('follows the public feed exactly as before when no token came back', async () => {
    const pub = publicFetch()
    const priv = privateFetch(() => Response.json([previewRelease('0.6.2')]))
    const { instance, readToken } = provider({
      installed: '0.5.0',
      fetch: pub,
      previewFetch: priv,
      edition: 'dev',
      token: undefined,
    })
    const info = await instance.getLatestVersion()
    expect(readToken).toHaveBeenCalledTimes(1)
    expect(info.version).toBe('0.5.1')
    expect(info).not.toHaveProperty('previewAsset')
    expect(priv).not.toHaveBeenCalled()
    expect(pub.mock.calls.map(([url]) => url)).toEqual([
      'https://github.com/Leonxlnx/tastecode/releases.atom',
      'https://api.github.com/repos/Leonxlnx/tastecode/releases/tags/v0.5.1',
    ])
  })

  it.each([
    ['no access', () => new Response('{"message":"Not Found"}', { status: 404 })],
    ['a revoked token', () => new Response('{"message":"Bad credentials"}', { status: 401 })],
    ['an empty repository', () => Response.json([])],
    [
      'offline',
      () => {
        throw new TypeError('fetch failed')
      },
    ],
  ])('falls back to the public feed with %s', async (_case, answer) => {
    const pub = publicFetch()
    const { instance } = provider({
      installed: '0.5.0',
      fetch: pub,
      previewFetch: privateFetch(answer),
      edition: 'dev',
      token: TOKEN,
    })
    expect((await instance.getLatestVersion()).version).toBe('0.5.1')
    expect(authorizedUrls(pub)).toEqual([])
  })

  it.each([
    [
      'the connection failed',
      () => {
        throw new TypeError(`fetch failed for Bearer ${TOKEN}`)
      },
      'GitHub could not be reached to check for updates.',
    ],
    [
      'GitHub had an outage',
      () => new Response('', { status: 502 }),
      'GitHub answered the update check with HTTP 502.',
    ],
    [
      'GitHub limits this account',
      () => new Response('', { status: 403, headers: { 'retry-after': '120' } }),
      /GitHub is limiting update checks/,
    ],
    [
      'the answer was cut off',
      () => new Response('[{"tag_name":'),
      'GitHub returned an invalid release list.',
    ],
  ])('does not say "up to date" when %s', async (_case, answer, message) => {
    const pub = publicFetch()
    const { instance } = provider({
      installed: '0.6.1',
      fetch: pub,
      previewFetch: privateFetch(answer),
      edition: 'dev',
      token: TOKEN,
    })
    const failure = await instance.getLatestVersion().then(
      () => undefined,
      (error: unknown) => error as Error,
    )
    expect(failure?.message).toMatch(message)
    expect(String(failure?.stack) + String(failure?.cause)).not.toContain(TOKEN)
  })

  it('passes over a preview build that is not for this computer', async () => {
    const mac = `mac-${process.arch}`
    const both = previewRelease('0.6.2')
    const name = `TasteCode-0.6.2-${mac}.dmg`
    both.assets.push({
      ...both.assets[0]!,
      name,
      browser_download_url: `https://github.com/${PREVIEW}/releases/download/v0.6.2/${name}`,
    })
    const ask = async (releases: unknown[], installed: string) => {
      const pub = publicFetch()
      const { instance } = provider({
        installed,
        fetch: pub,
        previewFetch: privateFetch(() => Response.json(releases)),
        edition: 'dev',
        token: TOKEN,
        platform: 'darwin',
      })
      return { info: await instance.getLatestVersion(), pub }
    }
    // 0.6.3 has a Windows installer only.
    const older = await ask([previewRelease('0.6.3'), both], '0.6.1')
    expect(older.info).toMatchObject({ version: '0.6.2', asset: { name } })
    expect(older.pub).not.toHaveBeenCalled()
    // The Mac that has 0.6.2 is up to date.
    expect((await ask([previewRelease('0.6.3'), both], '0.6.2')).info.version).toBe('0.6.2')
    // None at all: the public feed decides, instead of an error at every check.
    const none = await ask([previewRelease('0.6.3')], '0.6.1')
    expect(none.info.version).toBe('0.6.1')
    expect(none.pub).toHaveBeenCalled()
  })

  it('never asks gh or the private feed in a release build', async () => {
    const pub = publicFetch()
    const priv = privateFetch(() => Response.json([previewRelease('0.6.2')]))
    const { instance, readToken } = provider({
      installed: '0.5.0',
      fetch: pub,
      previewFetch: priv,
      edition: 'release',
      token: TOKEN,
    })
    expect((await instance.getLatestVersion()).version).toBe('0.5.1')
    expect(readToken).not.toHaveBeenCalled()
    expect(priv).not.toHaveBeenCalled()
  })

  it('keeps the token out of a failed download message', async () => {
    const pub = publicFetch()
    const priv = vi.fn<ReleaseFetch>(async (url) => {
      if (url.endsWith('/releases?per_page=100&page=1'))
        return Response.json([previewRelease('0.6.2')])
      throw new Error(`socket closed while sending authorization: Bearer ${TOKEN}`)
    })
    const { instance } = provider({
      installed: '0.6.1',
      fetch: pub,
      previewFetch: priv,
      edition: 'dev',
      token: TOKEN,
    })
    const source = instance.assetSource(await instance.getLatestVersion(), pub)
    const failure = await source.fetch(source.url).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(failure).toBeInstanceOf(Error)
    expect(String((failure as Error).message)).not.toContain(TOKEN)
    expect((failure as Error).cause).toBeUndefined()
    // A redirect that is not one is refused, also without the token.
    const refusing = vi.fn<ReleaseFetch>(async (url) =>
      url.endsWith('/releases?per_page=100&page=1')
        ? Response.json([previewRelease('0.6.2')])
        : new Response('nope', { status: 403 }),
    )
    const second = provider({
      installed: '0.6.1',
      fetch: pub,
      previewFetch: refusing,
      edition: 'dev',
      token: TOKEN,
    }).instance
    const refused = second.assetSource(await second.getLatestVersion(), pub)
    await expect(refused.fetch(refused.url)).rejects.toThrow(/HTTP 403/)
  })
})

describe('the update controller on the preview channel', () => {
  let logs: ReturnType<typeof vi.spyOn>[]
  beforeEach(() => {
    logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    )
  })
  afterEach(() => vi.restoreAllMocks())

  /** electron-updater's part, reduced to what the controller sees. */
  function clientFor(instance: GitHubReleaseProvider, installed: string): UpdateClient {
    const events = new EventEmitter()
    return {
      allowDowngrade: false,
      allowPrerelease: true,
      autoDownload: false,
      autoInstallOnAppQuit: false,
      on: ((event: string, listener: (...args: unknown[]) => void) => {
        events.on(event, listener)
        return undefined
      }) as unknown as UpdateClient['on'],
      checkForUpdates: (async () => {
        events.emit('checking-for-update')
        const info: UpdateInfo = await instance.getLatestVersion()
        events.emit(gt(info.version, installed) ? 'update-available' : 'update-not-available', info)
        return null
      }) as unknown as UpdateClient['checkForUpdates'],
      downloadUpdate: (async () => []) as unknown as UpdateClient['downloadUpdate'],
      quitAndInstall: vi.fn(),
    }
  }

  it('shows the preview version, and the token reaches no state, log or error', async () => {
    const { instance } = provider({
      installed: '0.6.1',
      fetch: publicFetch(),
      previewFetch: privateFetch(() => Response.json([previewRelease('0.6.2')])),
      edition: 'dev',
      token: TOKEN,
    })
    const states: unknown[] = []
    const errors: unknown[] = []
    const controller = createAppUpdateController({
      currentVersion: '0.6.1',
      enabled: true,
      installOnQuit: false,
      loadUpdater: async () => clientFor(instance, '0.6.1'),
      onError: (cause) => errors.push(cause),
    })
    controller.subscribe((state) => states.push(state))
    await controller.check('user')
    expect(controller.state()).toMatchObject({ status: 'downloading', version: '0.6.2' })
    expect(errors).toEqual([])
    expect(JSON.stringify(states)).not.toContain(TOKEN)
    for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN)
  })

  it('reports a broken preview release without the token', async () => {
    const broken = { ...previewRelease('0.6.2'), assets: [] }
    const { instance } = provider({
      installed: '0.6.1',
      fetch: publicFetch(),
      previewFetch: privateFetch(() => Response.json([broken])),
      edition: 'dev',
      token: TOKEN,
    })
    const errors: unknown[] = []
    const controller = createAppUpdateController({
      currentVersion: '0.6.1',
      enabled: true,
      installOnQuit: false,
      loadUpdater: async () => clientFor(instance, '0.6.1'),
      onError: (cause) => errors.push(cause),
    })
    const state = await controller.check('user')
    expect(state.status).toBe('error')
    expect(state.error).toMatch(/missing/)
    expect(JSON.stringify(state)).not.toContain(TOKEN)
    expect(errors.map((error) => String(error))).not.toContain(TOKEN)
    expect(String(errors[0])).not.toContain(TOKEN)
  })
})

import type { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import electronUpdater, { type AppUpdater, type CancellationToken } from 'electron-updater'
import { getAppCacheDir, type AppAdapter } from 'electron-updater/out/AppAdapter.js'
import type { DownloadUpdateOptions } from 'electron-updater/out/AppUpdater.js'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { GenericProvider } from 'electron-updater/out/providers/GenericProvider.js'
import { gt } from 'semver'
import type { UpdateClient } from './app-updater.js'
import {
  assetFromUpdateInfo,
  GitHubReleaseProvider,
  type ReleaseFetch,
} from './github-release-provider.js'
import { prepareDmgUpdate } from './dmg-update.js'
import type { BuildEdition } from './owned-server-env.js'
import { previewFeedFor } from './preview-channel.js'
import { servePreparedUpdate, withUpdateDirectory } from './prepared-update.js'
import { downloadVerified } from './update-download.js'
import { updaterLogger } from './update-log.js'
import { isInvalidUpdate } from './update-validation.js'

export type ReleaseDownloads = {
  fetch: ReleaseFetch
  /** Where an interrupted download waits to be continued, across restarts. */
  directory: string
}

const activeDownloads = new WeakMap<
  AppUpdater,
  {
    token: CancellationToken
    finished: Promise<string[]>
    /** electron-updater is copying it into the place of the update that was ready before. */
    handedOver: () => boolean
  }
>()

/**
 * Stops a download, unless it is being copied into the place of an installer that is ready.
 * electron-updater keeps both in one folder and empties it when the copy is stopped, so there
 * would be nothing left to install. The copy takes seconds, is verified before it takes the place,
 * and until then the ready one can be installed.
 */
export function callOffDownload(updater: AppUpdater & Pick<UpdateClient, 'installProblem'>): void {
  const active = activeDownloads.get(updater)
  if (!active) return
  const ready = updater.installProblem !== undefined && updater.installProblem() === undefined
  if (!(ready && active.handedOver())) active.token.cancel()
}

export async function downloadRelease(
  updater: AppUpdater,
  options: DownloadUpdateOptions,
  install: (prepared: DownloadUpdateOptions) => Promise<string[]>,
  downloads: ReleaseDownloads,
) {
  const executor = new ElectronHttpExecutor((auth, callback) =>
    updater.emit('login', auth, callback),
  )
  const abort = new AbortController()
  const cancel = () => abort.abort()
  options.cancellationToken.on('cancel', cancel)
  if (options.cancellationToken.cancelled) cancel()
  const cancelled = () => new Error('Update download was cancelled.')
  let handedOver = false
  const finished = withUpdateDirectory(async (directory) => {
    const info = options.updateInfoAndProvider.info
    const asset = assetFromUpdateInfo(info)
    const provider = options.updateInfoAndProvider.provider
    const source =
      provider instanceof GitHubReleaseProvider
        ? provider.assetSource(info, downloads.fetch)
        : { url: asset.browser_download_url, fetch: downloads.fetch }
    const downloaded = await downloadVerified({
      url: source.url,
      size: asset.size,
      sha256: asset.digest.slice('sha256:'.length),
      extension: path.extname(asset.name),
      directory: downloads.directory,
      fetch: source.fetch,
      signal: abort.signal,
      onProgress: (progress) => updater.emit('download-progress', progress),
    }).catch((error: unknown) => {
      throw abort.signal.aborted ? cancelled() : error
    })
    // Every byte is here and verified, including when an earlier attempt had
    // already fetched them all. What follows is preparation, not download.
    updater.emit('download-progress', {
      total: asset.size,
      delta: 0,
      transferred: asset.size,
      percent: 100,
      bytesPerSecond: 0,
    })
    // The verified bytes stay until this version is installed (update-not-available, below, clears
    // them): an update that waits for the next start would otherwise be fetched in full again.
    try {
      const file = asset.name.endsWith('.dmg')
        ? await prepareDmgUpdate(downloaded, directory, info.version, abort.signal)
        : downloaded
      if (abort.signal.aborted) throw cancelled()
      return await servePreparedUpdate(file, info, (url, prepared) => {
        // From here on it can no longer be stopped without losing one that was ready before.
        if (abort.signal.aborted) throw cancelled()
        handedOver = true
        return install({
          ...options,
          disableDifferentialDownload: true,
          updateInfoAndProvider: {
            info: prepared,
            provider: new GenericProvider({ provider: 'generic', url }, updater, {
              executor,
              platform: asset.name.endsWith('.dmg') ? 'darwin' : 'win32',
              isUseMultipleRangeRequest: false,
            }),
          },
        })
      })
    } catch (error) {
      // A local copy or preparation failure says nothing about them. Bytes that fail signature
      // or package validation can never install.
      if (!abort.signal.aborted && isInvalidUpdate(error))
        await rm(downloaded, { force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {})
      throw error
    }
  }).finally(() => {
    activeDownloads.delete(updater)
    options.cancellationToken.removeListener('cancel', cancel)
  })
  activeDownloads.set(updater, {
    token: options.cancellationToken,
    finished,
    handedOver: () => handedOver,
  })
  return finished
}

type ReleaseOptions = ConstructorParameters<typeof electronUpdater.MacUpdater>[0]

/**
 * Runs `quitAndInstall` of electron-updater's MacUpdater so that a failure leaves nothing behind.
 * While Squirrel does not hold the update yet, that call adds a listener which ends the app as
 * soon as it does. Kept after a failure, the next background download would restart the app
 * unasked, with chats running.
 */
export function installOnce(native: EventEmitter, quitAndInstall: () => void): void {
  const before = native.listeners('update-downloaded')
  native.once('error', () => {
    for (const listener of native.listeners('update-downloaded'))
      if (!before.includes(listener))
        native.removeListener('update-downloaded', listener as (...args: unknown[]) => void)
  })
  quitAndInstall()
}

class DmgUpdater extends electronUpdater.MacUpdater {
  constructor(
    options: ReleaseOptions,
    private readonly downloads: ReleaseDownloads,
  ) {
    super(options)
  }

  protected override doDownloadUpdate(options: DownloadUpdateOptions): Promise<string[]> {
    return downloadRelease(
      this,
      options,
      (prepared) => super.doDownloadUpdate(prepared),
      this.downloads,
    )
  }

  override quitAndInstall(): void {
    // Electron's autoUpdater, private to MacUpdater. Not imported here: this file's tests run
    // without Electron.
    const native = Reflect.get(this, 'nativeUpdater') as EventEmitter
    installOnce(native, () => super.quitAndInstall())
  }
}

/** Exported for its test, which gives it an app of its own. */
export class ExeUpdater extends electronUpdater.NsisUpdater {
  constructor(
    options: ReleaseOptions,
    private readonly downloads: ReleaseDownloads,
    app?: AppAdapter,
  ) {
    super(options, app)
  }

  protected override doDownloadUpdate(options: DownloadUpdateOptions): Promise<string[]> {
    return downloadRelease(
      this,
      options,
      (prepared) => super.doDownloadUpdate(prepared),
      this.downloads,
    )
  }

  /** The installer can be gone hours after its download: a cleaner or a virus scanner took it. */
  installProblem(): string | undefined {
    const file = this.installerPath
    return file && existsSync(file) ? undefined : 'The downloaded update is no longer there.'
  }
}

export function createReleaseUpdater(release: {
  fetch: ReleaseFetch
  /** The packaged edition; only the developer edition follows the preview feed. */
  edition?: BuildEdition | undefined
  /** Takes what electron-updater says. */
  log: (text: string) => void
}): AppUpdater &
  Pick<UpdateClient, 'besideReady' | 'installProblem'> & { dispose: () => Promise<void> } {
  // Installers are about 500 MB. An interrupted download waits in the machine's
  // cache (Library/Caches, or local AppData on Windows, never roaming AppData).
  const downloads = {
    fetch: release.fetch,
    directory: path.join(getAppCacheDir(), 'TasteCode', 'update-downloads'),
  }
  const preview = previewFeedFor(release.edition)
  const options = {
    provider: 'custom' as const,
    updateProvider: GitHubReleaseProvider,
    fetch: release.fetch,
    ...(preview ? { preview } : {}),
  }
  const updater =
    process.platform === 'darwin'
      ? new DmgUpdater(options, downloads)
      : process.platform === 'win32'
        ? new ExeUpdater(options, downloads)
        : undefined
  if (!updater) throw new Error('App updates are supported on Windows and macOS.')
  updater.logger = updaterLogger(release.log)
  updater.disableDifferentialDownload = true
  updater.disableWebInstaller = true
  // Bytes of an update that is no longer needed, for example after a manual
  // install, would otherwise sit in the cache until the next release.
  updater.on('update-not-available', () => {
    void rm(downloads.directory, { recursive: true, force: true }).catch(() => {})
  })
  return Object.assign(updater, {
    // The Windows installer waits in a file of its own until the newer one is whole here. On
    // macOS Squirrel holds the ready update, and what a second one does to it is not known.
    ...(process.platform === 'win32'
      ? {
          besideReady: {
            newer: (version: string, than: string) => gt(version, than),
            cancel: () => callOffDownload(updater),
          },
        }
      : {}),
    dispose: async () => {
      const finished = activeDownloads.get(updater)?.finished
      callOffDownload(updater)
      await finished?.catch(() => {})
    },
  })
}

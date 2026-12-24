import { EventEmitter } from 'node:events'
import type { UpdateInfo } from 'electron-updater'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { endApp } from './app-end.js'
import {
  createAppUpdateController,
  installsUpdateOnQuit,
  parseRunningAgents,
} from './app-updater.js'

function fakeUpdater() {
  const emitter = new EventEmitter()
  return Object.assign(emitter, {
    autoDownload: true,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    allowDowngrade: true,
    checkForUpdates: vi.fn().mockResolvedValue(null),
    downloadUpdate: vi.fn().mockResolvedValue([]),
    quitAndInstall: vi.fn(),
  })
}

const info = { version: '0.1.0-beta.2' }

afterEach(() => vi.useRealTimers())

describe('app update controller', () => {
  it('waits for updater cleanup on disposal', async () => {
    let finish!: () => void
    const cleanup = new Promise<void>((resolve) => {
      finish = resolve
    })
    const updater = Object.assign(fakeUpdater(), { dispose: vi.fn(() => cleanup) })
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.0-beta.7',
      enabled: true,
    })
    const result = controller.dispose()
    expect(result).toBe(cleanup)
    expect(updater.dispose).toHaveBeenCalledOnce()
    finish()
    await result
  })

  it('downloads an available beta once and installs only after it is ready', async () => {
    const updater = fakeUpdater()
    const states: string[] = []
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.0-beta.1',
      enabled: true,
    })
    controller.subscribe((state) => states.push(state.status))

    updater.emit('checking-for-update')
    updater.emit('update-available', info)
    expect(controller.install()).toBe(false)
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledOnce())
    updater.emit('download-progress', { percent: 54.6 })
    updater.emit('update-downloaded', info)

    expect(controller.state()).toEqual({
      status: 'ready',
      currentVersion: '0.1.0-beta.1',
      version: '0.1.0-beta.2',
    })
    expect(states).toEqual(['checking', 'downloading', 'downloading', 'ready'])
    expect(controller.install()).toBe(true)
    // Silent, and opens the new version by itself: no installer page waits for a click.
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('stays inert outside a packaged build', async () => {
    const updater = fakeUpdater()
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.0-beta.1',
      enabled: false,
    })

    await expect(controller.check()).resolves.toMatchObject({ status: 'unsupported' })
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('checks after startup and hourly while open, then stops on disposal', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.0-beta.1',
      enabled: true,
    })

    controller.start()
    await vi.advanceTimersByTimeAsync(14_999)
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    controller.start()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    controller.dispose()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('follows the newest release including prereleases and retains a ready download', async () => {
    const updater = fakeUpdater()
    const controller = createAppUpdateController({
      updater,
      currentVersion: '1.0.0',
      enabled: true,
    })
    expect(updater.allowPrerelease).toBe(true)
    expect(updater.allowDowngrade).toBe(false)
    updater.emit('update-downloaded', { version: '1.0.1' })
    await expect(controller.check()).resolves.toMatchObject({ status: 'ready', version: '1.0.1' })
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('does not load the optional updater before the automatic check', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    const loadUpdater = vi.fn().mockResolvedValue(updater)
    const controller = createAppUpdateController({
      loadUpdater,
      currentVersion: '0.1.0-beta.1',
      enabled: true,
    })

    controller.start()
    expect(controller.state()).toMatchObject({ status: 'idle' })
    expect(loadUpdater).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(14_999)
    expect(loadUpdater).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(loadUpdater).toHaveBeenCalledOnce()
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('shares the lazy updater across concurrent checks', async () => {
    const updater = fakeUpdater()
    const loadUpdater = vi.fn().mockResolvedValue(updater)
    const controller = createAppUpdateController({
      loadUpdater,
      currentVersion: '0.1.0-beta.1',
      enabled: true,
    })

    const first = controller.check()
    const second = controller.check()

    expect(second).toBe(first)
    await Promise.all([first, second])
    expect(loadUpdater).toHaveBeenCalledOnce()
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('reports a lazy updater load failure', async () => {
    const loadUpdater = vi.fn().mockRejectedValue(new Error('Updater failed to load.'))
    const controller = createAppUpdateController({
      loadUpdater,
      currentVersion: '0.1.0-beta.1',
      enabled: true,
    })

    await expect(controller.check()).resolves.toEqual({
      status: 'error',
      currentVersion: '0.1.0-beta.1',
      error: 'Updater failed to load.',
    })
  })

  it('retries a lazy updater load after a transient failure', async () => {
    const updater = fakeUpdater()
    const loadUpdater = vi
      .fn()
      .mockRejectedValueOnce(new Error('Updater failed to load.'))
      .mockResolvedValueOnce(updater)
    const controller = createAppUpdateController({
      loadUpdater,
      currentVersion: '0.1.0-beta.1',
      enabled: true,
    })

    await expect(controller.check()).resolves.toMatchObject({ status: 'error' })
    await expect(controller.check()).resolves.toMatchObject({ status: 'error' })

    expect(loadUpdater).toHaveBeenCalledTimes(2)
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('keeps a failed background check out of view and retries it with backoff', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    const offline = new Error('net::ERR_INTERNET_DISCONNECTED')
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('checking-for-update')
      updater.emit('error', offline)
      throw offline
    })
    const onError = vi.fn()
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
      onError,
    })
    const states: string[] = []
    controller.subscribe((state) => states.push(state.status))

    controller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(controller.state()).toEqual({ status: 'idle', currentVersion: '0.1.2' })
    expect(states).toEqual(['checking', 'idle'])
    expect(onError).toHaveBeenCalledOnce()
    expect(onError).toHaveBeenCalledWith(offline)

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1)
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3)

    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-not-available', { version: '0.1.2' })
    })
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(4)
    expect(controller.state()).toMatchObject({ status: 'current' })
    // A success returns to the hourly check.
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 - 1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(5)
    controller.dispose()
  })

  it('shows a background failure to a user who joined the attempt', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    let reject!: (error: Error) => void
    updater.checkForUpdates.mockImplementation(
      () => new Promise((_resolve, fail) => (reject = fail)),
    )
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })

    controller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    const joined = controller.check()
    reject(new Error('GitHub could not be reached.'))
    await expect(joined).resolves.toMatchObject({
      status: 'error',
      error: 'GitHub could not be reached.',
    })
    controller.dispose()
  })

  it('restores the last verdict when a background download fails, then retries', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-not-available', { version: '0.1.2' })
    })
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })

    controller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(controller.state()).toMatchObject({ status: 'current' })
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-available', { version: '0.1.3' })
    })
    updater.downloadUpdate.mockRejectedValue(new Error('socket hang up'))
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
    expect(controller.state()).toEqual({
      status: 'current',
      currentVersion: '0.1.2',
      version: '0.1.2',
    })
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(2)
    controller.dispose()
  })

  it('always shows a failed install of a ready update', async () => {
    const updater = fakeUpdater()
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-available', { version: '0.1.3' })
      updater.emit('update-downloaded', { version: '0.1.3' })
    })
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })

    await expect(controller.check('background')).resolves.toMatchObject({ status: 'ready' })
    updater.emit('error', new Error('The update is not signed by TasteCode.'))
    expect(controller.state()).toMatchObject({
      status: 'error',
      error: 'The update is not signed by TasteCode.',
    })
  })

  it('answers that an install was refused, and shows why', () => {
    const onInstall = vi.fn()
    const updater = fakeUpdater()
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
      onInstall,
    })
    updater.emit('update-downloaded', { version: '0.1.3' })
    // As electron-updater does: its error event comes before quitAndInstall returns.
    updater.quitAndInstall.mockImplementation(() => {
      updater.emit('error', new Error('The installer could not be started.'))
    })
    expect(controller.install()).toBe(false)
    expect(onInstall).toHaveBeenCalledExactlyOnceWith('0.1.3')
    expect(controller.state()).toMatchObject({
      status: 'error',
      error: 'The installer could not be started.',
    })
  })

  it('does not quit for an update whose download is gone, and fetches it again on Retry', async () => {
    const updater = Object.assign(fakeUpdater(), {
      installProblem: vi.fn((): string | undefined => 'The downloaded update is gone.'),
    })
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })
    updater.emit('update-downloaded', { version: '0.1.3' })
    expect(controller.installable()).toBe(false)
    expect(controller.state()).toMatchObject({
      status: 'error',
      error: 'The downloaded update is gone.',
    })
    expect(updater.quitAndInstall).not.toHaveBeenCalled()

    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-available', { version: '0.1.3' })
      return null
    })
    await controller.check()
    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
    updater.installProblem.mockReturnValue(undefined)
    updater.emit('update-downloaded', { version: '0.1.3' })
    expect(controller.installable()).toBe(true)
  })

  describe('with a newer release while one is ready', () => {
    async function ready() {
      vi.useFakeTimers()
      const updater = Object.assign(fakeUpdater(), {
        installProblem: vi.fn((): string | undefined => undefined),
        besideReady: {
          newer: (version: string, than: string) => version > than,
          cancel: vi.fn(),
        },
      })
      const finds = (version: string) =>
        updater.checkForUpdates.mockImplementation(async () => {
          updater.emit('checking-for-update')
          updater.emit('update-available', { version })
          return null
        })
      const onError = vi.fn()
      const controller = createAppUpdateController({
        updater,
        currentVersion: '0.6.0',
        enabled: true,
        onError,
      })
      const shown: string[] = []
      controller.subscribe((state) => shown.push(`${state.status} ${state.version ?? ''}`.trim()))
      finds('0.6.1')
      controller.start()
      await vi.advanceTimersByTimeAsync(15_000)
      updater.emit('update-downloaded', { version: '0.6.1' })
      shown.length = 0
      updater.downloadUpdate.mockClear()
      return {
        updater,
        controller,
        finds,
        shown,
        onError,
        hour: () => vi.advanceTimersByTimeAsync(60 * 60 * 1000),
      }
    }

    it('fetches it beside the ready one, which stays until the newer one is whole', async () => {
      const { updater, controller, finds, shown, hour } = await ready()
      await hour()
      expect(updater.downloadUpdate).not.toHaveBeenCalled()

      finds('0.6.2')
      await hour()
      expect(updater.downloadUpdate).toHaveBeenCalledOnce()
      updater.emit('download-progress', { percent: 40 })
      expect(controller.state()).toMatchObject({ status: 'ready', version: '0.6.1' })
      expect(controller.installsOnQuit()).toBe('0.6.1')
      expect(shown).toEqual([])
      updater.emit('update-downloaded', { version: '0.6.2' })
      expect(shown).toEqual(['ready 0.6.2'])
      expect(controller.installsOnQuit()).toBe('0.6.2')
    })

    it('keeps the ready one when the newer one fails, and tries that again', async () => {
      const { updater, controller, finds, shown, onError, hour } = await ready()
      finds('0.6.2')
      updater.downloadUpdate.mockRejectedValue(new Error('offline'))
      await hour()
      expect(onError).toHaveBeenCalledOnce()
      expect(shown).toEqual([])
      expect(controller.installable()).toBe(true)
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
      expect(updater.downloadUpdate).toHaveBeenCalledTimes(2)
      // What had begun to take its place and failed leaves nothing to install.
      updater.installProblem.mockReturnValue('gone')
      await vi.advanceTimersByTimeAsync(15 * 60 * 1000)
      expect(controller.state().status).toBe('idle')
    })

    it('stops fetching as the ready one is installed, and still shows a failed install', async () => {
      const { updater, controller, finds, onError, hour } = await ready()
      finds('0.6.2')
      let refuse!: (cause: Error) => void
      updater.downloadUpdate.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
      await hour()
      expect(controller.installable()).toBe(true)
      expect(updater.besideReady.cancel).toHaveBeenCalledOnce()
      controller.prepareForQuit(false)
      expect(updater.besideReady.cancel).toHaveBeenCalledOnce()
      refuse(new Error('Update download was cancelled.'))
      await vi.advanceTimersByTimeAsync(0)
      expect(onError).not.toHaveBeenCalled()
      updater.quitAndInstall.mockImplementation(() => {
        updater.emit('error', new Error('The installer could not be started.'))
      })
      expect(controller.install()).toBe(false)
      expect(controller.state().status).toBe('error')
    })

    it('installs the newer one when it takes the place while the app quits', async () => {
      const { updater, controller, finds, hour } = await ready()
      finds('0.6.2')
      await hour()
      // Called off too late: it is being copied into the place of the ready one.
      expect(controller.installable()).toBe(true)
      controller.prepareForQuit(false)
      expect(controller.installsOnQuit()).toBe('0.6.1')
      updater.emit('update-downloaded', { version: '0.6.2' })
      expect(controller.installsOnQuit()).toBe('0.6.2')
      expect(controller.install()).toBe(true)
    })

    it('goes on looking when Update was pressed while it asked and nothing was installed', async () => {
      const { updater, controller, hour } = await ready()
      let answer!: () => void
      updater.checkForUpdates.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (answer = resolve))
        updater.emit('update-available', { version: '0.6.2' })
        return null
      })
      await hour()
      expect(controller.installable()).toBe(true)
      answer()
      await vi.advanceTimersByTimeAsync(0)
      expect(updater.downloadUpdate).not.toHaveBeenCalled()

      updater.checkForUpdates.mockImplementation(async () => {
        updater.emit('update-available', { version: '0.6.2' })
        return null
      })
      await hour()
      expect(updater.downloadUpdate).toHaveBeenCalledOnce()
    })

    it('shows the newer one coming when Update is pressed as it takes the place', async () => {
      const { updater, controller, finds, hour } = await ready()
      finds('0.6.2')
      await hour()
      updater.installProblem.mockReturnValue('gone')
      expect(controller.installsOnQuit()).toBeUndefined()
      expect(controller.installable()).toBe(false)
      expect(updater.besideReady.cancel).not.toHaveBeenCalled()
      expect(controller.state()).toMatchObject({ status: 'downloading', version: '0.6.2' })
      updater.installProblem.mockReturnValue(undefined)
      updater.emit('update-downloaded', { version: '0.6.2' })
      expect(controller.state()).toMatchObject({ status: 'ready', version: '0.6.2' })
      expect(controller.installsOnQuit()).toBe('0.6.2')
    })
  })

  it('waits for a rate limit to reset instead of retrying early', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    updater.checkForUpdates.mockRejectedValueOnce(
      Object.assign(new Error('GitHub is limiting update checks.'), {
        retryAt: Date.now() + 15_000 + 40 * 60 * 1000,
      }),
    )
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })

    controller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(controller.state()).toMatchObject({ status: 'idle' })
    await vi.advanceTimersByTimeAsync(40 * 60 * 1000 - 1)
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    controller.dispose()
  })

  it('checks soon after waking when the hourly check came due during sleep', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })

    controller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    controller.resume()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()

    // Wall-clock time moves on while the hourly timer stands still.
    vi.setSystemTime(Date.now() + 8 * 60 * 60 * 1000)
    controller.resume()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    controller.dispose()
  })

  it('answers a check during a background download without starting another', async () => {
    const updater = fakeUpdater()
    let finish!: () => void
    updater.downloadUpdate.mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          finish = () => resolve([])
        }),
    )
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-available', { version: '0.1.3' })
    })
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })

    await controller.check('background')
    await expect(controller.check()).resolves.toMatchObject({
      status: 'downloading',
      version: '0.1.3',
    })
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
    finish()
  })

  it('settles on the hourly check after repeated background failures', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    updater.checkForUpdates.mockRejectedValue(new Error('offline'))
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })

    controller.start()
    for (const delay of [15_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 60 * 60_000])
      await vi.advanceTimersByTimeAsync(delay)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(60 * 60_000 - 1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(6)
    expect(controller.state()).toMatchObject({ status: 'idle' })
    controller.dispose()
  })

  it('clears an earlier failure once a later check succeeds', async () => {
    const updater = fakeUpdater()
    updater.checkForUpdates.mockRejectedValueOnce(new Error('offline'))
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit('update-not-available', { version: '0.1.2' })
    })
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })

    await expect(controller.check()).resolves.toMatchObject({ status: 'error' })
    await expect(controller.check()).resolves.toMatchObject({ status: 'current' })
  })

  it('stays inert when disabled, even on wake', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: false,
    })

    controller.start()
    vi.setSystemTime(Date.now() + 8 * 60 * 60 * 1000)
    controller.resume()
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000)
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
    expect(controller.state()).toMatchObject({ status: 'unsupported' })
  })

  it('prepares after the last byte and ignores the native updater local copy', async () => {
    const updater = fakeUpdater()
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-available', { version: '0.1.3' })
    })
    updater.downloadUpdate.mockReturnValue(new Promise(() => {}))
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })
    const states: string[] = []
    controller.subscribe((state) =>
      states.push(`${state.status}${state.progress === undefined ? '' : ` ${state.progress}`}`),
    )

    await controller.check()
    updater.emit('download-progress', { percent: 41.2 })
    updater.emit('download-progress', { percent: 100 })
    // electron-updater copies the prepared file and reports it from zero again.
    updater.emit('download-progress', { percent: 3 })
    updater.emit('download-progress', { percent: 100 })
    expect(controller.state()).toEqual({
      status: 'preparing',
      currentVersion: '0.1.2',
      version: '0.1.3',
    })
    await expect(controller.check()).resolves.toMatchObject({ status: 'preparing' })
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    updater.emit('update-downloaded', { version: '0.1.3' })
    expect(states).toEqual(['downloading', 'downloading 41', 'preparing', 'ready'])
  })

  describe('installing by itself on quit', () => {
    const ready = (options: { installOnQuit?: boolean; systemHoldsReadyUpdate?: boolean } = {}) => {
      const updater = fakeUpdater()
      const controller = createAppUpdateController({
        updater,
        currentVersion: '0.1.2',
        enabled: true,
        ...options,
      })
      updater.emit('update-downloaded', { version: '0.5.0' })
      return { updater, controller }
    }

    it('installs a ready update on quit in a release build when no agent runs', () => {
      const { updater, controller } = ready()
      expect(updater.autoInstallOnAppQuit).toBe(true)
      controller.prepareForQuit(false)
      expect(updater.autoInstallOnAppQuit).toBe(true)
      expect(updater.quitAndInstall).not.toHaveBeenCalled()
    })

    it('installs nothing on a quit that began while agents ran', () => {
      const { updater, controller } = ready()
      controller.prepareForQuit(true)
      expect(updater.autoInstallOnAppQuit).toBe(false)
      expect(updater.quitAndInstall).not.toHaveBeenCalled()
    })

    describe('on macOS, where the system already has a ready update', () => {
      const again = (controller: ReturnType<typeof ready>['controller']) => {
        const relaunch = vi.fn()
        const quit = vi.fn()
        controller.prepareForQuit(true)
        endApp({
          updater: controller,
          installRequested: false,
          startAgain: true,
          onInstall: () => {},
          relaunch,
          quit,
        })
        return { relaunch, quit }
      }

      it('lets the installer open the app again, also after a quit with agents running', () => {
        const { updater, controller } = ready({ systemHoldsReadyUpdate: true })
        const { relaunch } = again(controller)
        expect(updater.quitAndInstall).toHaveBeenCalledOnce()
        // The old version would start while its files are replaced.
        expect(relaunch).not.toHaveBeenCalled()
        // Read by quitAndInstall: false would hand the same update over a second time.
        expect(updater.autoInstallOnAppQuit).toBe(true)
      })

      it('starts the same version again when the system never got the update', () => {
        const { updater, controller } = ready({
          systemHoldsReadyUpdate: true,
          installOnQuit: false,
        })
        const { relaunch, quit } = again(controller)
        expect(updater.quitAndInstall).not.toHaveBeenCalled()
        expect(relaunch).toHaveBeenCalledOnce()
        expect(quit).toHaveBeenCalledOnce()
      })

      it('still holds back an update that is not ready when the quit begins', () => {
        const updater = fakeUpdater()
        const controller = createAppUpdateController({
          updater,
          currentVersion: '0.4.0',
          enabled: true,
          systemHoldsReadyUpdate: true,
        })
        controller.prepareForQuit(true)
        updater.emit('update-available', { version: '0.5.0' })
        expect(updater.autoInstallOnAppQuit).toBe(false)
      })
    })

    it('keeps the answer from the start of the quit while the agents shut down', () => {
      const { updater, controller } = ready()
      controller.prepareForQuit(true)
      // The server stops, the agents end, and the next report says none run.
      controller.prepareForQuit(false)
      expect(updater.autoInstallOnAppQuit).toBe(false)

      const idle = ready()
      idle.controller.prepareForQuit(false)
      // Only the first call of a quit counts, in either direction.
      idle.controller.prepareForQuit(true)
      expect(idle.updater.autoInstallOnAppQuit).toBe(true)
    })

    it('applies a quit that began with agents to an updater loaded later', async () => {
      const updater = fakeUpdater()
      const controller = createAppUpdateController({
        loadUpdater: vi.fn().mockResolvedValue(updater),
        currentVersion: '0.1.2',
        enabled: true,
      })
      controller.prepareForQuit(true)
      await controller.check()
      expect(updater.autoInstallOnAppQuit).toBe(false)
    })

    it('never installs by itself in a dev build, but installs on Update', () => {
      const { updater, controller } = ready({ installOnQuit: false })
      expect(updater.autoInstallOnAppQuit).toBe(false)
      expect(controller.state()).toMatchObject({ status: 'ready', version: '0.5.0' })
      controller.prepareForQuit(false)
      expect(updater.autoInstallOnAppQuit).toBe(false)
      expect(updater.quitAndInstall).not.toHaveBeenCalled()
      expect(controller.install()).toBe(true)
      expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true)
    })

    it('installs on quit outside a dev build, and in one only a newer preview build', () => {
      const release = { version: '0.7.0' } as UpdateInfo
      const preview = { ...release, previewAsset: 'https://api.github.com/x' } as UpdateInfo
      // A dev build would otherwise trade its extra providers for the release's.
      expect(installsUpdateOnQuit('dev', release)).toBe(false)
      expect(installsUpdateOnQuit('dev', preview)).toBe(true)
      expect(installsUpdateOnQuit('release', release)).toBe(true)
      expect(installsUpdateOnQuit(undefined, release)).toBe(true)
    })

    it('decides for each update it finds, and names the version a quit installs', () => {
      const updater = fakeUpdater()
      const controller = createAppUpdateController({
        updater,
        currentVersion: '0.6.0',
        enabled: true,
        installOnQuit: (info) => installsUpdateOnQuit('dev', info),
      })
      const found = (info: object) => {
        updater.emit('update-available', info)
        updater.emit('update-downloaded', { version: '0.6.4' })
      }
      found({ version: '0.6.4' })
      expect(updater.autoInstallOnAppQuit).toBe(false)
      expect(controller.installsOnQuit()).toBeUndefined()
      found({ version: '0.6.4', previewAsset: 'https://api.github.com/x' })
      expect(updater.autoInstallOnAppQuit).toBe(true)
      expect(controller.installsOnQuit()).toBe('0.6.4')
      controller.prepareForQuit(true)
      expect(controller.installsOnQuit()).toBeUndefined()
    })

    it('says that the last install did not take, and tries again only on Update', () => {
      const updater = fakeUpdater()
      const controller = createAppUpdateController({
        updater,
        currentVersion: '0.6.0',
        enabled: true,
        failedInstall: '0.6.4',
      })
      updater.emit('update-available', { version: '0.6.4' })
      updater.emit('update-downloaded', { version: '0.6.4' })
      expect(controller.state()).toMatchObject({ status: 'ready', installFailed: true })
      expect(updater.autoInstallOnAppQuit).toBe(false)
      expect(controller.install()).toBe(true)
      // A newer version is none of that.
      updater.emit('update-available', { version: '0.6.5' })
      updater.emit('update-downloaded', { version: '0.6.5' })
      expect(controller.state().installFailed).toBeUndefined()
      expect(updater.autoInstallOnAppQuit).toBe(true)
    })

    it('accepts only a whole, non-negative running agent count', () => {
      expect(parseRunningAgents(0)).toBe(0)
      expect(parseRunningAgents(3)).toBe(3)
      for (const value of [-1, 1.5, Number.NaN, Infinity, '2', true, null, undefined, {}])
        expect(parseRunningAgents(value)).toBeUndefined()
    })
  })

  it('keeps a background preparation failure out of view', async () => {
    const updater = fakeUpdater()
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-not-available', { version: '0.1.2' })
    })
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.1.2',
      enabled: true,
    })
    await controller.check('background')
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-available', { version: '0.1.3' })
    })
    let fail!: (error: Error) => void
    updater.downloadUpdate.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))

    await controller.check('background')
    updater.emit('download-progress', { percent: 100 })
    expect(controller.state()).toMatchObject({ status: 'preparing' })
    fail(new Error('The DMG app version does not match the release.'))
    await vi.waitFor(() => expect(controller.state()).toMatchObject({ status: 'current' }))
  })

  it('backs off when the native updater refuses the same version after update-downloaded', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    const refusal = new Error('The update is not signed by TasteCode.')
    let version = '0.6.1'
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('checking-for-update')
      updater.emit('update-available', { version })
      return null
    })
    updater.downloadUpdate.mockImplementation(async () => {
      // MacUpdater emits update-downloaded before handing off to Squirrel.Mac, which can fail
      // immediately afterwards.
      updater.emit('update-downloaded', { version })
      updater.emit('error', refusal)
      throw refusal
    })
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.6.0',
      enabled: true,
    })

    controller.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(controller.state()).toMatchObject({ status: 'error', error: refusal.message })

    // 1st retry: 5m.
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)

    // 2nd retry: 15m (must not reset back to 5m).
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3)

    // 3rd retry: 30m.
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(4)

    // 4th retry: hourly cap (60m).
    await vi.advanceTimersByTimeAsync(60 * 60_000 - 1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(5)

    // A newer release starts a fresh backoff schedule.
    version = '0.6.2'
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(7)
    controller.dispose()
  })

  it('pauses automatic retries on a read-only volume error while keeping manual retry available', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater()
    const readOnly = new Error(
      'Cannot update while running on a read-only volume. The application is on a read-only volume.',
    )
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('checking-for-update')
      updater.emit('update-available', { version: '0.6.1' })
      return null
    })
    // Simulate async preparation/handoff so checkForUpdates resolves first (arming the hourly
    // fallback timer in finally) before Squirrel refuses on read-only volume.
    updater.downloadUpdate.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => {
            updater.emit('update-downloaded', { version: '0.6.1' })
            updater.emit('error', readOnly)
            reject(readOnly)
          }, 50)
        }),
    )
    const onError = vi.fn()
    const controller = createAppUpdateController({
      updater,
      currentVersion: '0.6.0',
      enabled: true,
      onError,
    })

    controller.start()
    await vi.advanceTimersByTimeAsync(15_000 + 50)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(controller.state()).toMatchObject({ status: 'error', error: readOnly.message })

    // No automatic retry at 5m, 1h, or 24h, nor after waking from sleep.
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000)
    controller.resume()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)

    // Manual retry still runs and stays paused if read-only persists.
    const manual = controller.check('user')
    await vi.advanceTimersByTimeAsync(50)
    await manual
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(controller.state()).toMatchObject({ status: 'error', error: readOnly.message })
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)

    // Once a manual check finds the app is current, automatic hourly checks resume.
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-not-available', { version: '0.6.0' })
      return null
    })
    await expect(controller.check('user')).resolves.toMatchObject({ status: 'current' })
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(4)
    controller.dispose()
  })
})

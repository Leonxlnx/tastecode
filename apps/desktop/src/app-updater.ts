import type { AppUpdater, UpdateInfo } from 'electron-updater'
import type { BuildEdition } from './owned-server-env.js'

export type UpdateClient = Pick<
  AppUpdater,
  | 'allowDowngrade'
  | 'allowPrerelease'
  | 'autoDownload'
  | 'autoInstallOnAppQuit'
  | 'checkForUpdates'
  | 'downloadUpdate'
  | 'on'
  | 'quitAndInstall'
> & {
  dispose?: () => void | Promise<void>
  /** Why the downloaded update cannot be installed after all, or undefined while it can. */
  installProblem?: () => string | undefined
  /**
   * For a client whose ready update stays installable while a newer one is fetched. Without it
   * the search for updates ends with the first one that is ready.
   */
  besideReady?: {
    newer: (version: string, than: string) => boolean
    /** Stops fetching the newer one. One already being put in the ready one's place goes on. */
    cancel: () => void
  }
}

export type AppUpdateState = {
  status:
    | 'unsupported'
    | 'idle'
    | 'checking'
    | 'downloading'
    | 'preparing'
    | 'current'
    | 'ready'
    | 'error'
  currentVersion: string
  version?: string
  progress?: number
  error?: string
  /** With `ready`: this version was being installed when the app last ended, and is not here. */
  installFailed?: boolean
}

type Timer = ReturnType<typeof setTimeout>

/** Who asked for an update attempt. Only a person's own attempt may show its failure. */
export type UpdateCheckOrigin = 'user' | 'background'

const FIRST_CHECK_DELAY = 15_000
const CHECK_INTERVAL = 60 * 60 * 1000
// A failed background attempt retries sooner than the hourly check, then backs
// off so an offline machine does not keep asking GitHub.
const RETRY_DELAYS = [5 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000]

// GitHub names the moment its rate limit resets; asking sooner is wasted.
function retryAt(cause: unknown): number | undefined {
  if (typeof cause !== 'object' || cause === null || !('retryAt' in cause)) return undefined
  return typeof cause.retryAt === 'number' ? cause.retryAt : undefined
}

// Running from a mounted DMG or macOS App Translocation cannot self-heal until the user moves the
// app and restarts it, so repeating background checks would only re-prepare the same update.
function isReadOnlyVolumeError(cause: unknown): boolean {
  const text = cause instanceof Error ? cause.message : String(cause)
  return /read-only volume/i.test(text)
}

export function createAppUpdateController(
  options: {
    currentVersion: string
    enabled: boolean
    /**
     * Whether a downloaded update may install by itself when the app quits, or
     * how to tell for one update. A dev build says no for the public release: it
     * still finds, downloads and offers it, but installs it only when the user
     * clicks Update, so quitting never swaps its providers for the release's.
     * Defaults to true.
     */
    installOnQuit?: boolean | ((info: UpdateInfo) => boolean)
    /**
     * macOS: Squirrel.Mac is given an update that may install on quit as soon as it is ready, and
     * replaces the app once it has exited, whatever is decided later.
     */
    systemHoldsReadyUpdate?: boolean
    /** The version whose install did not take the last time (install-attempt.ts). */
    failedInstall?: string | undefined
    /** The native installer is about to be started for this version. */
    onInstall?: (version: string) => void
    /** Receives every failure, including the background ones the UI never shows. */
    onError?: (cause: unknown) => void
    setTimeoutFn?: typeof setTimeout
    clearTimeoutFn?: typeof clearTimeout
  } & (
    | { updater: UpdateClient; loadUpdater?: never }
    | { updater?: never; loadUpdater: () => Promise<UpdateClient> }
  ),
) {
  const listeners = new Set<(state: AppUpdateState) => void>()
  const setTimeoutFn = options.setTimeoutFn ?? setTimeout
  const clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout
  const lazyLoadUpdater = options.loadUpdater
  let timer: Timer | undefined
  let started = false
  let checking: Promise<AppUpdateState> | undefined
  let loading: Promise<UpdateClient> | undefined
  let updater = options.updater
  let updaterConfigured = false
  let state: AppUpdateState = {
    status: options.enabled ? 'idle' : 'unsupported',
    currentVersion: options.currentVersion,
  }
  // One attempt is a check plus the download it starts. electron-updater reports
  // a failure twice (an `error` event and a rejected promise); count it once.
  let attempt = 0
  let failedAttempt = -1
  let failures = 0
  let failedVersion: string | undefined
  let autoPaused = false
  let quiet = false
  let settled = state
  let lastCheckAt = 0
  // A newer update sought or fetched while an older one is ready. The state stays `ready` with
  // the older one until the newer one is whole: someone who leaves the app open over several
  // releases gets the last of them with one restart.
  let beside: { version?: string; installsOnQuit: boolean; cancelled: boolean } | undefined
  const mayInstallOnQuit = (info: UpdateInfo) => {
    // An installer that just failed is not started again unseen; Update still does.
    if (info.version === options.failedInstall) return false
    const rule = options.installOnQuit ?? true
    return typeof rule === 'function' ? rule(info) : rule
  }
  let quitPrepared = false
  // Set when a quit begins while agents run; that quit installs nothing.
  let quitWithAgents = false

  const clearTimer = () => {
    if (timer) clearTimeoutFn(timer)
    timer = undefined
  }

  const reschedule = (delay: number) => {
    if (!started || autoPaused) return
    clearTimer()
    timer = setTimeoutFn(() => {
      timer = undefined
      void check('background').finally(() => {
        // A failure has already set its own, shorter retry, or paused background checks.
        if (!timer && !autoPaused) reschedule(CHECK_INTERVAL)
      })
    }, delay)
    timer.unref?.()
  }

  const publish = (next: AppUpdateState) => {
    state = next
    for (const listener of listeners) listener(state)
  }
  const versioned = (status: AppUpdateState['status'], info: UpdateInfo): AppUpdateState => ({
    status,
    currentVersion: options.currentVersion,
    version: info.version,
  })
  const retryLater = (cause: unknown) => {
    failures += 1
    options.onError?.(cause)
    const backoff = RETRY_DELAYS[failures - 1] ?? CHECK_INTERVAL
    const deferred = retryAt(cause)
    reschedule(deferred === undefined ? backoff : Math.max(backoff, deferred - Date.now()))
  }
  const fail = (cause: unknown) => {
    if (failedAttempt === attempt) return
    failedAttempt = attempt
    if (beside) {
      const { cancelled } = beside
      beside = undefined
      if (!cancelled) retryLater(cause)
      // The ready one is as good as before, unless the newer one had begun to take its place.
      if (updater?.installProblem?.() !== undefined)
        publish({ status: 'idle', currentVersion: options.currentVersion })
      return
    }
    if (state.status === 'ready' && state.version) failedVersion = state.version
    if (isReadOnlyVolumeError(cause)) {
      autoPaused = true
      clearTimer()
      options.onError?.(cause)
    } else {
      retryLater(cause)
    }
    // An offline launch or a GitHub outage is not the user's problem until they
    // ask. A failed install of a ready update always is.
    if (quiet && state.status !== 'ready') {
      publish(settled)
      return
    }
    publish({
      status: 'error',
      currentVersion: options.currentVersion,
      error: cause instanceof Error ? cause.message : String(cause),
    })
  }
  const succeed = (next: AppUpdateState) => {
    failures = 0
    failedVersion = undefined
    if (autoPaused) {
      autoPaused = false
      reschedule(CHECK_INTERVAL)
    }
    publish(next)
  }
  /** The ready update may be installed next: no newer one is fetched any more. One that is being
      put in its place by now goes on, and whichever is there as the installer starts is installed.
      Where the ready one is gone, the newer one is what is left to wait for. */
  const holdReady = () => {
    if (!beside || beside.cancelled || updater?.installProblem?.() !== undefined) return
    beside.cancelled = true
    updater?.besideReady?.cancel()
  }

  const configureUpdater = (client: UpdateClient): UpdateClient => {
    if (updaterConfigured) return client
    updater = client
    updaterConfigured = true
    client.autoDownload = false
    // Read when the download finishes, and again on Windows when the app quits:
    // electron-updater registers its quit handler only if this is true then, so
    // a dev build that starts with false never gets one.
    client.autoInstallOnAppQuit = options.installOnQuit !== false && !quitWithAgents
    client.allowPrerelease = true
    client.allowDowngrade = false
    client.on('checking-for-update', () => {
      if (!beside) publish({ status: 'checking', currentVersion: options.currentVersion })
    })
    client.on('update-not-available', (info) => {
      if (!beside) return succeed(versioned('current', info))
      beside = undefined
      failures = 0
    })
    client.on('update-available', (info) => {
      if (beside) {
        const newer = client.besideReady?.newer(
          info.version,
          state.version ?? options.currentVersion,
        )
        // Called off while it asked: this search is over, and the next one may find it again.
        if (!newer || beside.cancelled) {
          beside = undefined
          failures = 0
          return
        }
        beside.version = info.version
        beside.installsOnQuit = mayInstallOnQuit(info)
        void client.downloadUpdate().catch(fail)
        return
      }
      client.autoInstallOnAppQuit = mayInstallOnQuit(info) && !quitWithAgents
      publish(versioned('downloading', info))
      void client.downloadUpdate().catch(fail)
    })
    client.on('download-progress', (progress) => {
      if (beside) return
      // After the last byte, verification and the hand-over to the native
      // updater take a while, and electron-updater reports its local copy as a
      // second download from 0 percent. Neither is the user's download.
      if (state.status === 'preparing') return
      publish(
        progress.percent >= 100
          ? {
              status: 'preparing',
              currentVersion: options.currentVersion,
              ...(state.version ? { version: state.version } : {}),
            }
          : {
              ...state,
              status: 'downloading',
              currentVersion: options.currentVersion,
              progress: Math.round(progress.percent),
            },
      )
    })
    client.on('update-downloaded', (info) => {
      if (beside) {
        client.autoInstallOnAppQuit = beside.installsOnQuit && !quitWithAgents
        beside = undefined
      }
      // MacUpdater emits update-downloaded before handing the update to Squirrel.Mac, which may
      // refuse it moments later. Keep the failure count for the same version through that handoff
      // so repeated refusals back off instead of looping at the first retry delay.
      if (info.version !== failedVersion) {
        failures = 0
        failedVersion = undefined
      }
      publish({
        ...versioned('ready', info),
        ...(info.version === options.failedInstall ? { installFailed: true } : {}),
      })
    })
    client.on('error', fail)
    return client
  }

  if (updater) configureUpdater(updater)

  const loadUpdater = (): Promise<UpdateClient> => {
    if (updater) return Promise.resolve(updater)
    if (!lazyLoadUpdater) return Promise.reject(new Error('No app updater is available.'))
    loading ??= lazyLoadUpdater()
      .then(configureUpdater)
      .catch((error: unknown) => {
        loading = undefined
        throw error
      })
    return loading
  }

  const check = (origin: UpdateCheckOrigin = 'user'): Promise<AppUpdateState> => {
    if (!options.enabled) return Promise.resolve(state)
    // A person who joins a background attempt is now waiting on its outcome.
    if (origin === 'user') quiet = false
    if (checking) return checking
    if (['downloading', 'preparing'].includes(state.status)) return Promise.resolve(state)
    if (state.status === 'ready') {
      if (origin === 'user' || beside || quitPrepared || !updater?.besideReady)
        return Promise.resolve(state)
      beside = { installsOnQuit: false, cancelled: false }
    }
    attempt += 1
    quiet = origin === 'background'
    settled = state
    lastCheckAt = Date.now()
    checking = loadUpdater()
      .then((client) => client.checkForUpdates())
      .then(
        () => state,
        (error) => {
          fail(error)
          return state
        },
      )
      .finally(() => {
        checking = undefined
      })
    return checking
  }

  return {
    state: () => state,
    check,
    /**
     * Whether the ready update can still be installed. A download that is gone (a cleaner or
     * a virus scanner took it) is reported as any failed install, and Retry fetches it again.
     */
    installable: (): boolean => {
      if (state.status !== 'ready' || !updater) return false
      const problem = updater.installProblem?.()
      if (problem === undefined) {
        holdReady()
        return true
      }
      attempt += beside ? 0 : 1
      if (beside?.version) {
        // The newer one comes in its place: from here on it is the update being fetched.
        updater.autoInstallOnAppQuit = beside.installsOnQuit && !quitWithAgents
        const { version } = beside
        beside = undefined
        quiet = false
        publish({ status: 'downloading', currentVersion: options.currentVersion, version })
        return false
      }
      fail(new Error(problem))
      return false
    },
    /**
     * Starts the native installer, which quits the app and opens the new version. False when
     * it refused at once; a later refusal arrives as an `error` state.
     *
     * Silent on Windows: the assisted installer would otherwise end on a page that waits for a
     * click before it opens the app again. macOS has no such choice.
     */
    install: (): boolean => {
      if (state.status !== 'ready' || !updater) return false
      if (state.version) options.onInstall?.(state.version)
      // What fails from here on is this install, not the search for a newer one.
      beside = undefined
      attempt += 1
      try {
        updater.quitAndInstall(true, true)
      } catch (cause) {
        fail(cause)
      }
      return state.status === 'ready'
    },
    /** The version a quit from here installs by itself, or undefined. */
    installsOnQuit: (): string | undefined =>
      state.status === 'ready' &&
      updater?.autoInstallOnAppQuit === true &&
      updater.installProblem?.() === undefined
        ? state.version
        : undefined,
    /**
     * Called once, when a quit begins, with whether any agent was running.
     * Whatever the agents do while the server shuts down, the answer at that
     * moment decides: such a quit installs nothing, and the ready update waits
     * for a later quit or the Update button.
     *
     * The quit itself ends those agents, so installing would not cut anything
     * off. But the person was in the middle of work and is likely to start
     * TasteCode again right away, and on Windows the update runs as a separate
     * installer after the app has exited, which closes a TasteCode that is
     * running and replaces its files. A quick relaunch would race it, and so
     * would the agents started in it.
     *
     * An update that macOS already has is installed by this quit all the same
     * (systemHoldsReadyUpdate). The flag then goes on saying so: someone who
     * opens the app again meanwhile waits for the installer (app-end.ts)
     * instead of starting the version it is replacing.
     */
    prepareForQuit: (agentsRunning: boolean) => {
      if (quitPrepared) return
      quitPrepared = true
      holdReady()
      if (!agentsRunning) return
      if (options.systemHoldsReadyUpdate && state.status === 'ready') return
      quitWithAgents = true
      if (updater) updater.autoInstallOnAppQuit = false
    },
    subscribe: (listener: (next: AppUpdateState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start: () => {
      if (!options.enabled || started) return
      started = true
      lastCheckAt = Date.now()
      reschedule(FIRST_CHECK_DELAY)
    },
    // Timers stand still while the machine sleeps, so a check that came due
    // overnight would otherwise wait another hour of waking time.
    resume: () => {
      if (started && Date.now() - lastCheckAt >= CHECK_INTERVAL) reschedule(FIRST_CHECK_DELAY)
    },
    dispose: () => {
      started = false
      clearTimer()
      listeners.clear()
      // One that is gone, or whose place a newer one was taking, is no installer to start.
      if (updater?.installProblem?.() !== undefined) updater.autoInstallOnAppQuit = false
      return updater?.dispose?.()
    },
  }
}

export type AppUpdateController = ReturnType<typeof createAppUpdateController>

/**
 * Whether a build's downloaded update may install by itself when the app
 * quits. The public release offers fewer providers than a dev build: a dev
 * build offers it, but installs it only on Update. A newer build from the
 * team's preview feed is a dev build like this one and installs as usual.
 * An unpackaged run has no edition (and no updater).
 */
export function installsUpdateOnQuit(edition: BuildEdition | undefined, info: UpdateInfo): boolean {
  // Only the preview feed's answers name a preview asset (github-release-provider.ts, whose
  // chunk loads with the first check, not here).
  return edition !== 'dev' || 'previewAsset' in info
}

/**
 * How many chats the renderer reports with a running turn (starting, working,
 * or waiting on an approval or a question), across every project, background
 * chat and split pane. Anything else is not a count.
 */
export function parseRunningAgents(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/**
 * TasteCode's own updates, as the classic client handled them (apps/web/src/bridge.ts and
 * app-update-install.ts): the app updater's state from the desktop shell, a check when asked,
 * and the install.
 *
 * The shell checks by itself (soon after it starts, then hourly) and downloads what it finds;
 * a failure it found on its own stays quiet until someone asks. Installing restarts
 * TasteCode, and the restart cuts off every chat that is still working, so Update asks first
 * while chats run: install now, or wait and install by itself once the last one ends. Installed
 * now, the chats go on by themselves in the new version; the app's own end cuts them off, for a
 * chat that was stopped stays stopped. With that switched off (Settings, "Continue after a
 * restart") they are stopped first, each as its own Stop would. The sidebar's count says which chats run (it changes on status changes, never per
 * streamed delta), and the server has the last word before anything installs, because a
 * queued prompt starts the next turn a moment after the last one ended.
 *
 * Only a turn holds the install. Queued prompts on their own don't: they're saved and come
 * back after the restart, and a chat can hold them for good with no turn running, which
 * would keep the update waiting forever.
 */
import type { SourceCheck } from '@yolren/contracts'
import { PRODUCT_NAME } from './product'
import type { ShellBridge, UpdateState } from './shell'

export type { UpdateState }

type RunningChats = {
  running: number
  /** How many of them go on by themselves after the update; absent when chats don't do that. */
  goOn?: number
}

export type InstallState =
  | { phase: 'idle'; failed?: boolean }
  /** Asking the server whether chats run before a click installs. */
  | { phase: 'checking' }
  /** Update was pressed while chats run: stop them now, or wait for them? */
  | ({ phase: 'confirming' } & RunningChats)
  /** Installs by itself once `running` reaches zero. */
  | ({ phase: 'waiting' } & RunningChats)
  /** Install now: stopping the running chats, then installing. */
  | { phase: 'stopping'; running: number }
  | { phase: 'installing' }

export type UpdateGate = {
  /** How many chats the server runs a turn in, or is starting one in (no count: it can't say),
      and whether chats that an update ends go on by themselves after it. */
  runningChats(): Promise<{ count?: number; goOn?: boolean }>
  /** Ends the running turns; queued prompts stay for after the restart. */
  stopRunningChats(): Promise<void>
}

/** A chat that ends sends its next queued prompt within a moment; wait that long first. */
export const INSTALL_SETTLE_MS = 750
const MAX_RECHECK_MS = 8_000
/** The sidebar knows of running chats: a server that says nothing holds the question no longer. */
export const ASK_SERVER_MS = 1_500

/** "1 chat", "3 chats". */
export const chatCount = (running: number) => `${running} ${running === 1 ? 'chat' : 'chats'}`
/** The chats a restart would stop, while Update asks about them. */
export const runningLabel = (running: number) => `${chatCount(running)} still running`
/** The update waits for them. */
export const waitingLabel = (running: number) =>
  `Installs when ${chatCount(running)} ${running === 1 ? 'finishes' : 'finish'}`

/** What becomes of the running chats when the update installs now. One that waits for an answer
    waits for the person after it too. */
export function goOnLabel(running: number, goOn: number): string {
  const asking = running - goOn
  if (asking === 0)
    return running === 1 ? 'It goes on after the update' : 'They go on after the update'
  if (goOn === 0)
    return running === 1
      ? 'It waits for you after the update'
      : 'They wait for you after the update'
  return `${goOn} ${goOn === 1 ? 'goes' : 'go'} on after the update, ${asking} ${asking === 1 ? 'waits' : 'wait'} for you`
}

/** Where the update stands for a button that offers it: shown only while there's news. */
export const offered = (state: UpdateState | undefined) =>
  !!state && ['downloading', 'preparing', 'ready', 'error'].includes(state.status)

/** A network code (net::ERR_PROXY_CONNECTION_FAILED) says nothing a person can act on. */
const NET_CODE = /\s*\(?\bnet::ERR_[A-Z_]+\)?/g
const OFFLINE = 'Check your connection, then try again.'
/** What the updater's own messages mean for the person reading them, first match first. */
const REASONS: [RegExp, string][] = [
  [/\bENOSPC\b|no space left/i, 'There isn’t enough free disk space for the update.'],
  [
    /\b(?:EACCES|EPERM|EBUSY)\b/,
    'Another program is using the update’s files, such as a virus scanner. Try again in a moment.',
  ],
  [
    /read-only volume/i,
    `Move ${PRODUCT_NAME} to the Applications folder and open it from there, then try again.`,
  ],
  [
    /^The newest release is missing /,
    'The new version has no download for this computer yet. Try again later.',
  ],
  [
    /does not match the GitHub file hash|larger than GitHub announced/,
    'The download arrived damaged. Try again to load it afresh.',
  ],
  [
    /not signed by the application owner|signature mismatch|did not pass validation/i,
    `The download isn’t signed by ${PRODUCT_NAME}’s makers, so it was not installed.`,
  ],
  [/\bHTTP 5\d\d\b/, 'GitHub has trouble answering right now. Try again in a few minutes.'],
  [
    /^(?:fetch failed|terminated|socket hang up)|\b(?:ECONN\w+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|aborted due to timeout/,
    OFFLINE,
  ],
  // A program's output, or an answer that could not be read: nothing in it helps.
  [/^(?:Command failed|[[{])/, 'The update couldn’t be read. Try again in a few minutes.'],
]

/** Why an update failed, in words a person can act on. */
export function plainUpdateError(error: string | undefined): string {
  const known = REASONS.find(([pattern]) => pattern.test(error ?? ''))
  if (known) return known[1]
  const plain = (error ?? '').replace(NET_CODE, '').trim().split('\n')[0]!
  if (!plain) return OFFLINE
  return /[.!?]$/.test(plain) ? plain : `${plain}.`
}

/** The update was started, and the app came back in the version it had. */
export const notInstalled = (update: UpdateState) =>
  `${update.version ? `Version ${update.version}` : 'The update'} didn’t install last time. Press Update to try again.`
export const INSTALL_FAILED = 'The update couldn’t be installed. Try again.'

export type Updates = ReturnType<typeof createUpdates>

export function createUpdates(deps: {
  bridge: Pick<
    ShellBridge,
    'getUpdateState' | 'checkForUpdates' | 'installUpdate' | 'onUpdateState'
  > | null
  gate: UpdateGate | null
  /** Compares a checkout with GitHub, for a build without the app updater. */
  source?: () => Promise<SourceCheck>
  setTimeoutFn?: typeof setTimeout
  clearTimeoutFn?: typeof clearTimeout
}) {
  const { bridge, gate } = deps
  const later = deps.setTimeoutFn ?? setTimeout
  const cancel = deps.clearTimeoutFn ?? clearTimeout
  const listeners = new Set<() => void>()
  let update: UpdateState | undefined
  let install: InstallState = { phase: 'idle' }
  /** The sidebar's running count, as last reported, and how many of them wait for an answer. */
  let live = 0
  let asking = 0
  /** Chats that an update ends go on after it, as the server last said. */
  let chatsGoOn = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let recheck = INSTALL_SETTLE_MS
  let started = false

  const changed = () => {
    for (const listener of listeners) listener()
  }
  const publish = (next: InstallState) => {
    install = next
    changed()
  }
  /** Read afresh after an await: a press or a report may have moved it on. */
  const phase = (): InstallState['phase'] => install.phase
  const take = (next: UpdateState) => {
    const before = update?.status
    update = next
    if (next.status === 'error' && install.phase !== 'idle') {
      // The shell accepted the install and it failed after that (macOS says so only then).
      clearTimer()
      install = { phase: 'idle', failed: true }
    } else if (install.phase === 'idle' && install.failed && next.status !== before)
      // A new attempt is under way: the failed one is over.
      install = { phase: 'idle' }
    changed()
  }

  function clearTimer() {
    if (timer !== undefined) cancel(timer)
    timer = undefined
  }

  /** This many run now, as an install state holds them. */
  const chats = (running: number): RunningChats =>
    chatsGoOn ? { running, goOn: running - Math.min(asking, running) } : { running }
  const sameChats = (a: RunningChats, b: RunningChats) =>
    a.running === b.running && a.goOn === b.goOn

  /** Reads the shell's state once and follows it; a push that comes first wins. */
  function start() {
    if (started) return
    started = true
    if (!bridge?.getUpdateState) {
      take({ status: 'unsupported', currentVersion: '' })
      return
    }
    let pushed = false
    bridge.onUpdateState?.((next) => {
      pushed = true
      take(next)
    })
    void bridge.getUpdateState().then(
      (next) => {
        if (!pushed) take(next)
      },
      () => {
        if (!pushed) take({ status: 'unsupported', currentVersion: '' })
      },
    )
  }

  async function serverRunning(): Promise<number | undefined> {
    if (!gate) return undefined
    try {
      const { count, goOn } = await gate.runningChats()
      chatsGoOn = goOn === true
      return count
    } catch {
      return undefined
    }
  }

  /** The same, for a press that waits for it: one that says nothing holds it no longer. */
  const serverInTime = (asked = serverRunning()) =>
    Promise.race([
      asked,
      new Promise<undefined>((resolve) => later(() => resolve(undefined), ASK_SERVER_MS)),
    ])

  async function installNow(): Promise<void> {
    clearTimer()
    recheck = INSTALL_SETTLE_MS
    publish({ phase: 'installing' })
    let installed = false
    try {
      installed = (await bridge?.installUpdate?.()) ?? false
    } catch {
      installed = false
    }
    // An install that started quits the app; until then this window keeps showing it.
    if (!installed) publish({ phase: 'idle', failed: true })
  }

  function scheduleSettle() {
    if (timer !== undefined) return
    timer = later(() => {
      timer = undefined
      void settle()
    }, recheck)
  }

  async function settle(): Promise<void> {
    if (install.phase !== 'waiting' || live > 0) return
    const running = await serverRunning()
    if (install.phase !== 'waiting' || live > 0) return
    if (!running) {
      await installNow()
      return
    }
    // The server still runs a chat the sidebar doesn't show yet (a queued prompt starting):
    // look again until its status arrives.
    if (!sameChats(install, chats(running))) publish({ phase: 'waiting', ...chats(running) })
    recheck = Math.min(recheck * 2, MAX_RECHECK_MS)
    scheduleSettle()
  }

  return {
    subscribe(listener: () => void) {
      start()
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** The updater's state; undefined until the shell has said. */
    update: () => update,
    install: () => install,

    /** Looks for an update now. A failure shows, as the person asked. */
    async check(): Promise<UpdateState | undefined> {
      start()
      if (!bridge?.checkForUpdates) return update
      try {
        const next = await bridge.checkForUpdates()
        take(next)
      } catch (cause) {
        take({
          status: 'error',
          currentVersion: update?.currentVersion ?? '',
          error: cause instanceof Error ? cause.message : String(cause),
        })
      }
      return update
    },

    /** Compares this checkout with GitHub, for a build without the app updater. */
    source: (): Promise<SourceCheck> =>
      deps.source ? deps.source() : Promise.resolve({ error: 'There’s no server to ask.' }),

    /** The sidebar's running count, after every status change (attention.ts). */
    reportRunningChats(count: number, askingNow = 0): void {
      const before = live
      live = count
      asking = askingNow
      if (install.phase === 'confirming') {
        // Once the last chat it asked about ends there's nothing left to stop; Update
        // installs at once again. Nothing installs without a press.
        if (count === 0) {
          if (before > 0) publish({ phase: 'idle' })
        } else if (!sameChats(install, chats(count)))
          publish({ phase: 'confirming', ...chats(count) })
        return
      }
      if (install.phase !== 'waiting') return
      if (count > 0) {
        clearTimer()
        recheck = INSTALL_SETTLE_MS
        if (!sameChats(install, chats(count))) publish({ phase: 'waiting', ...chats(count) })
        return
      }
      scheduleSettle()
    },

    /** Update: installs now when no chat runs, otherwise asks what to do with them. */
    async requestInstall(): Promise<void> {
      if (install.phase !== 'idle') return
      if (!gate) {
        if (live > 0) publish({ phase: 'confirming', ...chats(live) })
        else await installNow()
        return
      }
      publish({ phase: 'checking' })
      const server = live > 0 ? await serverInTime() : await serverRunning()
      // Install later or a second press may have moved on meanwhile.
      if (phase() !== 'checking') return
      // A turn the sidebar saw start while the server answered counts too.
      const running = Math.max(server ?? 0, live)
      if (running === 0) {
        await installNow()
        return
      }
      publish({ phase: 'confirming', ...chats(running) })
    },

    /** The answer to Update: wait, and install by itself once the running chats end. */
    installWhenChatsFinish(): void {
      if (install.phase !== 'confirming') return
      publish({ ...install, phase: 'waiting' })
      // Only the server knows of a chat that is still starting: look again until it says.
      if (live === 0) scheduleSettle()
    },

    /** The answer to Update, or Install now while waiting: installs at once. Chats that don't go
        on after it are stopped first. Where that was not said yet, nothing is done, and it is
        `confirming` or `waiting` again, for the control to ask. */
    async updateNow(): Promise<void> {
      const { phase: before } = install
      if (before !== 'confirming' && before !== 'waiting') return
      clearTimer()
      if (install.goOn !== undefined) {
        // It was said some time ago that they go on: "Continue after a restart" can be off since.
        publish({ phase: 'checking' })
        const running = Math.max((await serverInTime()) ?? 0, live)
        // Install later came first.
        if (phase() !== 'checking') return
        if (!chatsGoOn && running > 0) {
          // Asked again (the control does), and what waited for the chats' end goes on waiting.
          publish({ phase: before, ...chats(running) })
          if (before === 'waiting' && live === 0) scheduleSettle()
        }
        // Not one Stop: the new version leaves a stopped chat stopped.
        else await installNow()
        return
      }
      publish({ phase: 'stopping', running: install.running })
      try {
        await gate?.stopRunningChats()
      } catch {
        // Quitting ends those chats too; the person asked for the install now.
      }
      await installNow()
    },

    /** Install later: stop waiting, and forget a failed install. */
    cancelInstall(): void {
      clearTimer()
      recheck = INSTALL_SETTLE_MS
      if (install.phase === 'idle' && !install.failed) return
      publish({ phase: 'idle' })
    },
  }
}

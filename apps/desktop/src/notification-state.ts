import { execFile } from 'node:child_process'
import { powershell } from './office-hold.js'

/**
 * What the system does with this app's notifications now, and where the person changes that.
 *
 * Windows takes a notification while Do not disturb is on and puts it into its list without a
 * sound; the app is told nothing but that it was shown. So it is asked, by a small script that
 * reads (resources/notification-state.ps1): only when somebody looks (Settings), tries one, or
 * one was just sent, and a word is good for a minute. macOS is asked through the app's own
 * native part (native/glass.m); a Focus it tells nobody. Linux desktops say nothing of it.
 */

/** As the page hears it (`NotificationState`, packages/host-contracts). */
export type NotificationState =
  'on' | 'quiet' | 'urgent-only' | 'list-only' | 'app-off' | 'all-off' | 'unasked' | 'unknown'

/**
 * What the script says (`focus=1 setting=0 banner=1 urgent=1`). Switched off comes before Do not
 * disturb: that one ends by itself. `takesUrgent`: this Windows knows urgent notifications
 * (system-notes.ts); alarms only holds back those too.
 */
export function windowsState(said: string, takesUrgent = false): NotificationState {
  const found = /^focus=(\d|\?) setting=(\d|\?) banner=([01]) urgent=([01?])\s*$/m.exec(said)
  if (!found) return 'unknown'
  const [, focus, setting, banner, urgent] = found
  if (setting === '1' || setting === '4') return 'app-off'
  if (setting === '2' || setting === '3') return 'all-off'
  const comesUp = takesUrgent && urgent !== '0' && banner === '1'
  if (focus === '1' && comesUp) return 'urgent-only'
  if (focus === '1' || focus === '2') return 'quiet'
  if (banner === '0') return 'list-only'
  return focus === '0' && setting === '0' ? 'on' : 'unknown'
}

/**
 * What macOS says: the authorization (0 not asked, 1 denied, 2 allowed, 3 quietly, 4 for a while)
 * times ten, and the style of the banner (0 none, 1 banner, 2 alert). Negative: nothing yet.
 */
export function macState(said: number): NotificationState {
  if (!Number.isInteger(said) || said < 0) return 'unknown'
  const allowed = Math.floor(said / 10)
  if (allowed === 0) return 'unasked'
  if (allowed === 1) return 'app-off'
  return allowed === 3 || said % 10 === 0 ? 'list-only' : 'on'
}

/** The system's page where it is changed; none on Linux, whose desktops have no common one. */
export function settingsPage(platform: NodeJS.Platform, bundle: string): string | undefined {
  if (platform === 'win32') return 'ms-settings:notifications'
  if (platform !== 'darwin') return undefined
  return `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${bundle}`
}

/** How long a word holds where nobody asked for a fresh one. */
export const HOLDS_MS = 60_000

export class NotificationStates {
  readonly #read: () => Promise<NotificationState>
  readonly #now: () => number
  #last: { state: NotificationState; at: number } | undefined
  #asking: Promise<NotificationState> | undefined

  constructor(read: () => Promise<NotificationState>, now: () => number = Date.now) {
    this.#read = read
    this.#now = now
  }

  /** Never fails: a system that can't be asked is `unknown`. */
  ask(fresh = false): Promise<NotificationState> {
    if (!fresh && this.#last && this.#now() - this.#last.at < HOLDS_MS)
      return Promise.resolve(this.#last.state)
    this.#asking ??= this.#read()
      .catch((): NotificationState => 'unknown')
      .then((state) => {
        this.#last = { state, at: this.#now() }
        this.#asking = undefined
        return state
      })
    return this.#asking
  }
}

/** Far more than it takes, also on a computer under load. */
const SCRIPT_LIMIT_MS = 15_000

export function readWindows(
  script: string,
  appId: string,
  takesUrgent = false,
): Promise<NotificationState> {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']
  return new Promise((resolve) => {
    execFile(
      powershell(),
      [...args, '-File', script, '-AppId', appId],
      { windowsHide: true, timeout: SCRIPT_LIMIT_MS },
      (_error, said) => resolve(windowsState(said, takesUrgent)),
    )
  })
}

/** `notifications(true)` asks macOS anew and `notifications(false)` says what it answered. */
export type MacNotifications = { notifications?: (ask: boolean) => number }

const MAC_LIMIT_MS = 2_000
const MAC_STEP_MS = 40

export async function readMac(native: MacNotifications | undefined): Promise<NotificationState> {
  if (!native?.notifications) return 'unknown'
  native.notifications(true)
  for (let waited = 0; waited < MAC_LIMIT_MS; waited += MAC_STEP_MS) {
    await new Promise((resolve) => setTimeout(resolve, MAC_STEP_MS))
    const said = native.notifications(false)
    if (said >= 0) return macState(said)
  }
  return 'unknown'
}

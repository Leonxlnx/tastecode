import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  HOLDS_MS,
  macState,
  NotificationStates,
  readMac,
  readWindows,
  settingsPage,
  windowsState,
  type NotificationState,
} from './notification-state.js'

const SCRIPT = path.join(import.meta.dirname, '..', 'resources', 'notification-state.ps1')

describe('what Windows does with the notifications', () => {
  it.each([
    ['focus=0 setting=0 banner=1 urgent=?', 'on'],
    // Do not disturb, by hand or by a rule; and alarms only.
    ['focus=1 setting=0 banner=1 urgent=?', 'quiet'],
    ['focus=2 setting=0 banner=1 urgent=?\r\n', 'quiet'],
    // Switched off comes first: Do not disturb ends by itself.
    ['focus=1 setting=1 banner=1 urgent=?', 'app-off'],
    ['focus=1 setting=2 banner=1 urgent=?', 'all-off'],
    ['focus=0 setting=3 banner=1 urgent=?', 'all-off'],
    ['focus=0 setting=0 banner=0 urgent=?', 'list-only'],
    // What was not said is not made up.
    ['focus=? setting=0 banner=1 urgent=?', 'unknown'],
    ['focus=0 setting=? banner=1 urgent=?', 'unknown'],
    ['', 'unknown'],
    ['The term is not recognized', 'unknown'],
  ])('%s is %s', (said, state) => {
    expect(windowsState(said)).toBe(state)
  })

  it('lets what is urgent through Do not disturb, unless the person said no', () => {
    const quiet = 'focus=1 setting=0 banner=1 urgent='
    // Not asked yet: Windows does with the first one, which it shows.
    expect(windowsState(`${quiet}?`, true)).toBe('urgent-only')
    expect(windowsState(`${quiet}1`, true)).toBe('urgent-only')
    expect(windowsState(`${quiet}0`, true)).toBe('quiet')
    // A Windows from before urgent ones, and alarms only.
    expect(windowsState(`${quiet}1`)).toBe('quiet')
    expect(windowsState('focus=2 setting=0 banner=1 urgent=1', true)).toBe('quiet')
    expect(windowsState('focus=1 setting=0 banner=0 urgent=1', true)).toBe('quiet')
    expect(windowsState('focus=0 setting=0 banner=1 urgent=1', true)).toBe('on')
  })

  it.runIf(process.platform === 'win32')(
    'is really read from Windows',
    async () => {
      expect(['on', 'quiet', 'list-only', 'app-off', 'all-off']).toContain(
        await readWindows(SCRIPT, 'dev.tastecode.desktop.dev'),
      )
    },
    30_000,
  )

  // It writes to the registry, for an app nobody has: on a hosted computer only.
  it.runIf(process.platform === 'win32' && process.env['CI'])(
    'is off as soon as the switch on Windows’ page is, whatever Windows itself still says',
    async () => {
      const app = 'dev.tastecode.nobody'
      const key = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\${app}`
      const reg = (...args: string[]) => execFileSync('reg.exe', args, { windowsHide: true })
      expect(await readWindows(SCRIPT, app)).not.toBe('app-off')
      reg('add', key, '/v', 'Enabled', '/t', 'REG_DWORD', '/d', '0', '/f')
      try {
        expect(await readWindows(SCRIPT, app)).toBe('app-off')
      } finally {
        reg('delete', key, '/f')
      }
    },
    60_000,
  )

  it('is asked by a script that ships with the app', () => {
    expect(existsSync(SCRIPT)).toBe(true)
    const { build } = JSON.parse(
      readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'),
    ) as { build: unknown }
    expect(JSON.stringify(build)).toContain('"to":"notification-state.ps1"')
  })
})

describe('what macOS does with them', () => {
  it.each([
    [-1, 'unknown'],
    [0, 'unasked'],
    [1, 'unasked'],
    [10, 'app-off'],
    [20, 'list-only'],
    [21, 'on'],
    [22, 'on'],
    [31, 'list-only'],
  ])('%i is %s', (said, state) => {
    expect(macState(said)).toBe(state)
  })

  it('waits for the answer, which comes from another thread', async () => {
    let asked = 0
    const native = {
      notifications: (ask: boolean) => {
        if (ask) asked = 1
        else asked += 1
        return asked > 3 ? 10 : -1
      },
    }
    expect(await readMac(native)).toBe('app-off')
    expect(await readMac(undefined)).toBe('unknown')
  })
})

describe('asking', () => {
  it('is done once for many, holds a minute, and is done anew where somebody looks', async () => {
    let now = 0
    const read = vi.fn(() => Promise.resolve<NotificationState>('quiet'))
    const states = new NotificationStates(read, () => now)
    expect(await Promise.all([states.ask(), states.ask(true)])).toEqual(['quiet', 'quiet'])
    expect(read).toHaveBeenCalledTimes(1)
    now = HOLDS_MS - 1
    await states.ask()
    expect(read).toHaveBeenCalledTimes(1)
    await states.ask(true)
    expect(read).toHaveBeenCalledTimes(2)
    now += HOLDS_MS
    await states.ask()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('never fails', async () => {
    const states = new NotificationStates(() => Promise.reject(new Error('no PowerShell')))
    expect(await states.ask()).toBe('unknown')
  })
})

it('leads to the system’s own page, and nowhere where there is none', () => {
  expect(settingsPage('win32', 'x')).toBe('ms-settings:notifications')
  expect(settingsPage('darwin', 'dev.tastecode.desktop')).toMatch(
    /^x-apple\.systempreferences:.*Notifications.*id=dev\.tastecode\.desktop$/,
  )
  expect(settingsPage('linux', 'x')).toBeUndefined()
})

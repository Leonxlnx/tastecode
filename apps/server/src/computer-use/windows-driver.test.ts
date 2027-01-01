import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComputerDriverError } from './driver.js'
import { WINDOWS_HELPER_SCRIPT } from './windows-helper.js'
import {
  OWN_WINDOW_COVER,
  appProcessIds,
  OWN_WINDOW_REFUSED,
  WindowsComputerDriver,
  type HelperProcess,
} from './windows-driver.js'
import { windowsPowerShell } from '../windows-script.js'

const folders: string[] = []
const drivers: WindowsComputerDriver[] = []
afterEach(() => {
  for (const driver of drivers.splice(0)) driver.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function tempDir(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'tastecode-computer-test-'))
  folders.push(folder)
  return folder
}

/** A stand-in for the PowerShell helper that answers from a script, so nothing real runs. */
function fakeHelper(answer: (request: Record<string, unknown>) => unknown) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const events = new EventEmitter()
  const requests: Record<string, unknown>[] = []
  let killed = false
  let buffered = ''
  stdin.setEncoding('utf8')
  stdin.on('data', (chunk: string) => {
    buffered += chunk
    let newline = buffered.indexOf('\n')
    while (newline >= 0) {
      const line = buffered.slice(0, newline)
      buffered = buffered.slice(newline + 1)
      newline = buffered.indexOf('\n')
      const request = JSON.parse(line) as Record<string, unknown>
      requests.push(request)
      const reply = answer(request)
      if (reply !== undefined)
        stdout.write(`${JSON.stringify({ id: request['id'], ...(reply as object) })}\n`)
    }
  })
  const child: HelperProcess = {
    stdin,
    stdout,
    stderr,
    kill: () => {
      killed = true
      events.emit('exit', null)
      return true
    },
    once: ((event: string, listener: (value: never) => void) => {
      events.once(event, listener as (value: unknown) => void)
      return child
    }) as HelperProcess['once'],
  }
  return {
    child,
    requests,
    ready: () => stdout.write('{"ready":true}\n'),
    exit: (code: number, message = '') => {
      if (message) stderr.write(message)
      // A real process's exit comes after its last output.
      setImmediate(() => events.emit('exit', code))
    },
    killed: () => killed,
  }
}

function driverWith(
  helper: ReturnType<typeof fakeHelper>,
  options: { answerTimeoutMs?: number } = {},
) {
  const starts: string[] = []
  const driver = new WindowsComputerDriver({
    helperDir: tempDir(),
    protectedPids: [4242],
    start: (script) => {
      starts.push(script)
      return helper.child
    },
    ...options,
  })
  drivers.push(driver)
  return { driver, starts }
}

const signal = () => new AbortController().signal

describe('Windows computer-use driver', () => {
  it('writes its script into its own folder, starts it once and speaks one JSON line per action', async () => {
    const helper = fakeHelper((request) =>
      request['op'] === 'screen' ? { ok: true, width: 1920, height: 1080 } : { ok: true },
    )
    const { driver, starts } = driverWith(helper)
    const screen = driver.screen(signal())
    helper.ready()
    await expect(screen).resolves.toEqual({ width: 1920, height: 1080 })
    await driver.click({ x: 5, y: 6 }, 'right', 2, signal())
    await driver.type('Grüße\n', signal())
    await driver.key({ modifiers: ['ctrl'], key: 'c' }, signal())
    await driver.scroll({ x: 1, y: 2 }, 0, -3, signal())
    expect(starts).toHaveLength(1)
    expect(path.basename(starts[0]!)).toMatch(/^computer-helper-[0-9a-f]{12}\.ps1$/)
    // With a byte order mark, or Windows PowerShell 5.1 misreads the file.
    expect(readFileSync(starts[0]!, 'utf8')).toBe(`﻿${WINDOWS_HELPER_SCRIPT}`)
    expect(readdirSync(path.dirname(starts[0]!))).toHaveLength(1)
    expect(helper.requests.map(({ id: _id, ...rest }) => rest)).toEqual([
      { op: 'screen' },
      { op: 'click', x: 5, y: 6, button: 'right', count: 2, protect: [4242] },
      { op: 'type', text: 'Grüße\n', protect: [4242] },
      { op: 'key', modifiers: ['ctrl'], key: 'c', protect: [4242] },
      { op: 'scroll', x: 1, y: 2, dx: 0, dy: -3, protect: [4242] },
    ])
  })

  it("refuses input aimed at the app's own windows, for every input tool", async () => {
    // The helper's window lookup, stubbed: every point and the keyboard focus are the app's.
    const helper = fakeHelper((request) =>
      Array.isArray(request['protect']) && (request['protect'] as number[]).includes(4242)
        ? { ok: false, error: 'OWN_WINDOW' }
        : { ok: true },
    )
    const { driver } = driverWith(helper)
    helper.ready()
    const refused = new ComputerDriverError(OWN_WINDOW_REFUSED)
    await expect(driver.click({ x: 1, y: 1 }, 'left', 1, signal())).rejects.toThrow(refused)
    await expect(driver.scroll({ x: 1, y: 1 }, 0, 1, signal())).rejects.toThrow(refused)
    await expect(driver.type('Allow', signal())).rejects.toThrow(refused)
    await expect(driver.key({ modifiers: [], key: 'enter' }, signal())).rejects.toThrow(refused)
    expect(OWN_WINDOW_REFUSED).toMatch(/^Cannot act on .+ itself\./)
    // Every input request named the app's processes; the helper checks them where it sends.
    expect(helper.requests.every((request) => request['protect'] !== undefined)).toBe(true)
  })

  it("protects the server and the desktop process that started it, which owns the app's windows", async () => {
    const stub = { pid: 111, ppid: 222 }
    expect(appProcessIds(stub)).toEqual([111, 222])
    // The helper's window lookup, stubbed: the window under the point and the focused one
    // belong to the desktop process (the stub's ppid).
    const helper = fakeHelper((request) =>
      Array.isArray(request['protect']) && (request['protect'] as number[]).includes(stub.ppid)
        ? { ok: false, error: 'OWN_WINDOW' }
        : { ok: true },
    )
    const driver = new WindowsComputerDriver({
      helperDir: tempDir(),
      protectedPids: appProcessIds(stub),
      start: () => helper.child,
    })
    drivers.push(driver)
    helper.ready()
    const refused = new ComputerDriverError(OWN_WINDOW_REFUSED)
    await expect(driver.click({ x: 1, y: 1 }, 'left', 1, signal())).rejects.toThrow(refused)
    await expect(driver.type('Allow', signal())).rejects.toThrow(refused)
    expect(helper.requests.map((request) => request['protect'])).toEqual([
      [111, 222],
      [111, 222],
    ])
  })

  it('the real helper script checks the window before every input it sends', () => {
    // Pointer: the window under the point; keyboard: the window with the focus.
    expect(WINDOWS_HELPER_SCRIPT.match(/GuardPoint\(x, y\);\s*Send\(/g)).toHaveLength(3)
    expect(WINDOWS_HELPER_SCRIPT.match(/GuardFocus\(\);\s*(?:if|Send)\b/g)).toHaveLength(3)
    // No list of the app's processes, no input at all.
    expect(WINDOWS_HELPER_SCRIPT).toMatch(/protectedPids\.Length == 0\) throw/)
  })

  it('sends every click and wheel notch together with the move to the point it checked', () => {
    // A separate move and press would let the user's own mouse move the pointer in between,
    // so the press could land elsewhere (in the app's own window) than where it was checked.
    expect(WINDOWS_HELPER_SCRIPT).not.toContain('SetCursorPos')
    const pointerSends = WINDOWS_HELPER_SCRIPT.match(/GuardPoint\(x, y\);\s*Send\([^;]*\);/g) ?? []
    expect(pointerSends).toHaveLength(3)
    for (const send of pointerSends) {
      // One SendInput call: first the absolute move to (x, y), then the button or wheel event,
      // which carries the same absolute point.
      expect(send).toMatch(/Send\(new INPUT\[\] \{ At\(x, y, 0, 0\), At\(x, y, /)
      expect(send).not.toMatch(/Mouse\(/)
    }
    // The click sends its press and release in that same call.
    expect(WINDOWS_HELPER_SCRIPT).toMatch(
      /Send\(new INPUT\[\] \{ At\(x, y, 0, 0\), At\(x, y, down, 0\), At\(x, y, up, 0\) \}\);/,
    )
    // Absolute points on the whole virtual desktop (every monitor), not relative motion.
    expect(WINDOWS_HELPER_SCRIPT).toMatch(
      /MOUSEEVENTF_MOVE \| MOUSEEVENTF_ABSOLUTE \| MOUSEEVENTF_VIRTUALDESK/,
    )
  })

  it('returns the picture with the screen size it came from', async () => {
    const helper = fakeHelper(() => ({
      ok: true,
      png: 'iVBORw0KGgo=',
      screenWidth: 2560,
      screenHeight: 1440,
    }))
    const { driver } = driverWith(helper)
    helper.ready()
    await expect(driver.screenshot({ width: 1280, height: 720 }, signal())).resolves.toEqual({
      png: 'iVBORw0KGgo=',
      screen: { width: 2560, height: 1440 },
    })
    expect(helper.requests[0]).toMatchObject({ op: 'screenshot', width: 1280, height: 720 })
    // The helper covers the app's own windows in the picture: it needs them and the label.
    expect(helper.requests[0]).toMatchObject({ protect: [4242], label: OWN_WINDOW_COVER })
  })

  it('never sends a picture without covering the app, and fails when it cannot', () => {
    // Listed before the capture (no list, no picture) and covered before it is encoded.
    expect(WINDOWS_HELPER_SCRIPT).toMatch(
      /int\[\] before = OwnWindows\(\);[\s\S]*full = Capture\(sw, sh\);[\s\S]*after = OwnWindows\(\);[\s\S]*SameRects\(before, after\)[\s\S]*Cover\(picture, sw, sh, label, rects\.ToArray\(\)\);[\s\S]*picture\.Save/,
    )
    expect(WINDOWS_HELPER_SCRIPT).toMatch(/no screenshot was taken/)
    // A window that kept moving: three captures at most, then no picture.
    expect(WINDOWS_HELPER_SCRIPT).toMatch(
      /attempt == 2\) throw new Exception\("The app's windows kept moving, so no screenshot was taken/,
    )
    // Windows seen in any read of this screenshot, and the previous one's within a second.
    expect(WINDOWS_HELPER_SCRIPT).toMatch(/rects\.AddRange\(after\);/)
    expect(WINDOWS_HELPER_SCRIPT).toMatch(
      /TotalMilliseconds < 1000\) rects\.AddRange\(previousRects\)/,
    )
  })

  it("passes the helper's own refusal on", async () => {
    const helper = fakeHelper(() => ({ ok: false, error: 'Windows blocked the input.' }))
    const { driver } = driverWith(helper)
    helper.ready()
    await expect(driver.click({ x: 1, y: 1 }, 'left', 1, signal())).rejects.toThrow(
      new ComputerDriverError('Windows blocked the input.'),
    )
  })

  it('fails every waiting call when the helper ends, and starts a new one next time', async () => {
    const first = fakeHelper(() => undefined)
    const second = fakeHelper(() => ({ ok: true, width: 800, height: 600 }))
    const helpers = [first, second]
    const driver = new WindowsComputerDriver({
      helperDir: tempDir(),
      protectedPids: [4242],
      start: () => helpers.shift()!.child,
    })
    drivers.push(driver)
    const waiting = driver.screen(signal())
    first.exit(1, 'Add-Type : compile error\r\n')
    await expect(waiting).rejects.toThrow(/helper ended \(exit 1\): Add-Type : compile error/)
    const next = driver.screen(signal())
    second.ready()
    await expect(next).resolves.toEqual({ width: 800, height: 600 })
  })

  it('fails the waiting call when the pipe to the helper breaks before its end is seen', async () => {
    const helper = fakeHelper(() => undefined)
    const { driver } = driverWith(helper)
    const waiting = driver.screen(signal())
    helper.ready()
    await vi.waitFor(() => expect(helper.requests).toHaveLength(1))
    helper.child.stdin.emit('error', new Error('write EPIPE'))
    await expect(waiting).rejects.toThrow(/helper failed: write EPIPE/)
    expect(helper.killed()).toBe(true)
  })

  it('close() ends the helper and whatever it was doing', async () => {
    const helper = fakeHelper(() => undefined)
    const { driver } = driverWith(helper)
    helper.ready()
    const typing = driver.type('a long text', signal())
    await new Promise((resolve) => setTimeout(resolve, 5))
    driver.close()
    await expect(typing).rejects.toThrow(/stopped/)
    expect(helper.killed()).toBe(true)
  })

  it('gives up on an answer that never comes, and on a cancelled call', async () => {
    const helper = fakeHelper(() => undefined)
    const { driver } = driverWith(helper, { answerTimeoutMs: 20 })
    helper.ready()
    await expect(driver.screen(signal())).rejects.toThrow(/did not answer in time/)
    expect(helper.killed()).toBe(true)
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(driver.screen(cancelled.signal)).rejects.toThrow(/cancelled/)
  })

  it('runs the system copy of Windows PowerShell, never one found on PATH', () => {
    expect(windowsPowerShell()).toMatch(
      /[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i,
    )
  })
})

/**
 * The real helper, on Windows only, asked only for the screen's size and an unknown request:
 * it compiles and answers, and it neither reads the screen's picture nor moves or types.
 */
describe.runIf(process.platform === 'win32')('Windows computer-use helper', () => {
  it('compiles, reports the main display size and answers a bad request with an error', async () => {
    const driver = new WindowsComputerDriver({ helperDir: tempDir(), protectedPids: [process.pid] })
    drivers.push(driver)
    const screen = await driver.screen(signal())
    expect(screen.width).toBeGreaterThan(0)
    expect(screen.height).toBeGreaterThan(0)
    // An impossible picture size is refused before any screen is read.
    await expect(driver.screenshot({ width: 0, height: 0 }, signal())).rejects.toThrow(
      /bad picture size/,
    )
  }, 60_000)
})

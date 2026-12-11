import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { ComputerDriverError } from './driver.js'
import { WINDOWS_HELPER_SCRIPT } from './windows-helper.js'
import { WindowsComputerDriver, windowsPowerShell, type HelperProcess } from './windows-driver.js'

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
      { op: 'click', x: 5, y: 6, button: 'right', count: 2 },
      { op: 'type', text: 'Grüße\n' },
      { op: 'key', modifiers: ['ctrl'], key: 'c' },
      { op: 'scroll', x: 1, y: 2, dx: 0, dy: -3 },
    ])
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
    const driver = new WindowsComputerDriver({ helperDir: tempDir() })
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

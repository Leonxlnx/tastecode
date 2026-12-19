import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { ComputerDriverError } from './driver.js'
import { MAC_HELPER_ERRORS, MacComputerDriver, macComputerUseSupported } from './mac-driver.js'
import { OWN_WINDOW_COVER, OWN_WINDOW_REFUSED, type HelperProcess } from './windows-driver.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const NATIVE = path.join(here, '../../../desktop/native')
const HELPER_SOURCES = ['computer-helper.m', 'computer-input.m'].map((name) =>
  path.join(NATIVE, name),
)

const folders: string[] = []
const drivers: MacComputerDriver[] = []
afterEach(() => {
  for (const driver of drivers.splice(0)) driver.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** A stand-in for the native helper that answers from a script, so nothing real runs. */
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
      const request = JSON.parse(buffered.slice(0, newline)) as Record<string, unknown>
      buffered = buffered.slice(newline + 1)
      newline = buffered.indexOf('\n')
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
  const driver = new MacComputerDriver({
    helperPath: '/Applications/Example.app/Contents/Resources/computer-helper',
    protectedPids: [4242],
    start: (helperPath) => {
      starts.push(helperPath)
      return helper.child
    },
    ...options,
  })
  drivers.push(driver)
  return { driver, starts }
}

const signal = () => new AbortController().signal

describe('macOS computer-use driver', () => {
  it('starts the helper once and speaks one JSON line per action, naming the app every time', async () => {
    const helper = fakeHelper((request) =>
      request['op'] === 'screen' ? { ok: true, width: 3024, height: 1964 } : { ok: true },
    )
    const { driver, starts } = driverWith(helper)
    const screen = driver.screen(signal())
    helper.ready()
    await expect(screen).resolves.toEqual({ width: 3024, height: 1964 })
    await driver.click({ x: 5, y: 6 }, 'right', 2, signal())
    await driver.type('Grüße 👋\n', signal())
    await driver.key({ modifiers: ['meta'], key: 'c' }, signal())
    await driver.scroll({ x: 1, y: 2 }, 0, -3, signal())
    expect(starts).toEqual(['/Applications/Example.app/Contents/Resources/computer-helper'])
    expect(helper.requests.map(({ id: _id, ...rest }) => rest)).toEqual([
      { op: 'screen' },
      { op: 'click', x: 5, y: 6, button: 'right', count: 2, protect: [4242] },
      { op: 'type', text: 'Grüße 👋\n', protect: [4242] },
      { op: 'key', modifiers: ['meta'], key: 'c', protect: [4242] },
      { op: 'scroll', x: 1, y: 2, dx: 0, dy: -3, protect: [4242] },
    ])
  })

  it('words the helper refusals and missing permissions for the agent', async () => {
    const codes = ['OWN_WINDOW', 'LOCKED', 'NO_INPUT_ACCESS', 'NO_SCREEN_ACCESS']
    const helper = fakeHelper(() => ({ ok: false, error: codes.shift() }))
    const { driver } = driverWith(helper)
    helper.ready()
    await expect(driver.click({ x: 1, y: 1 }, 'left', 1, signal())).rejects.toThrow(
      new ComputerDriverError(OWN_WINDOW_REFUSED),
    )
    await expect(driver.type('secret', signal())).rejects.toThrow(/screen is locked/)
    await expect(driver.key({ modifiers: [], key: 'enter' }, signal())).rejects.toThrow(
      /Privacy & Security > Accessibility/,
    )
    await expect(driver.screenshot({ width: 10, height: 10 }, signal())).rejects.toThrow(
      /Privacy & Security > Screen & System Audio Recording/,
    )
    expect(Object.keys(MAC_HELPER_ERRORS).sort()).toEqual(
      ['LOCKED', 'NO_INPUT_ACCESS', 'NO_SCREEN_ACCESS', 'OWN_WINDOW'].sort(),
    )
  })

  it("passes the helper's other errors on as they are", async () => {
    const helper = fakeHelper(() => ({ ok: false, error: 'The point is outside the screen.' }))
    const { driver } = driverWith(helper)
    helper.ready()
    await expect(driver.click({ x: 1, y: 1 }, 'left', 1, signal())).rejects.toThrow(
      new ComputerDriverError('The point is outside the screen.'),
    )
  })

  it('returns the picture with the screen size it came from, and asks for the app to be covered', async () => {
    const helper = fakeHelper(() => ({
      ok: true,
      png: 'iVBORw0KGgo=',
      screenWidth: 3024,
      screenHeight: 1964,
    }))
    const { driver } = driverWith(helper)
    helper.ready()
    await expect(driver.screenshot({ width: 1232, height: 800 }, signal())).resolves.toEqual({
      png: 'iVBORw0KGgo=',
      screen: { width: 3024, height: 1964 },
    })
    expect(helper.requests[0]).toMatchObject({
      op: 'screenshot',
      width: 1232,
      height: 800,
      protect: [4242],
      label: OWN_WINDOW_COVER,
    })
  })

  it('fails every waiting call when the helper ends, and starts a new one next time', async () => {
    const first = fakeHelper(() => undefined)
    const second = fakeHelper(() => ({ ok: true, width: 800, height: 600 }))
    const helpers = [first, second]
    const driver = new MacComputerDriver({
      helperPath: 'computer-helper',
      protectedPids: [4242],
      start: () => helpers.shift()!.child,
    })
    drivers.push(driver)
    const waiting = driver.screen(signal())
    first.exit(1, 'dyld: Library not loaded\n')
    await expect(waiting).rejects.toThrow(/helper ended \(exit 1\): dyld: Library not loaded/)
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

  it('is offered from macOS 14 (Darwin 23) on', () => {
    expect(macComputerUseSupported('22.6.0')).toBe(false)
    expect(macComputerUseSupported('23.0.0')).toBe(true)
    expect(macComputerUseSupported('27.3.0')).toBe(true)
  })
})

describe('macOS computer-use helper source', () => {
  const source = HELPER_SOURCES.map((file) => readFileSync(file, 'utf8')).join('\n')

  it('checks the protect list, the lock and the permission before any input or picture', () => {
    expect(source).toMatch(
      /requireProtect\(@"screenshot was taken"\);[\s\S]*?requireUnlocked\(\);\s*requireScreenAccess\(\);\s*return screenshot\(/,
    )
    expect(source).toMatch(
      /requireProtect\(@"input was sent"\);\s*requireUnlocked\(\);\s*requireInputAccess\(\);/,
    )
  })

  it('checks the target before every click, wheel notch and key it sends', () => {
    // The point before the pointer moves and again before every press or notch.
    expect(source.match(/guardPoint\(point\);\s*pointTo\(point\);/g)).toHaveLength(2)
    expect(source).toMatch(/for \(long i = 1; i <= presses; i\+\+\) \{\s*guardPoint\(point\);/)
    expect(source).toMatch(/i < labs\(dy\) \+ labs\(dx\); i\+\+\) \{\s*guardPoint\(point\);/)
    // The keyboard focus before every typed character and every key combination.
    expect(source).toMatch(/if \(\[piece isEqualToString:@"\\r"\]\) continue;\s*guardFocus\(\);/)
    expect(source).toMatch(/guardFocus\(\);\s*CGEventFlags flags = 0;/)
  })

  it('leaves the app out of the picture, covers it, and re-reads its windows around the capture', () => {
    expect(source).toMatch(/initWithDisplay:display excludingWindows:hidden/)
    expect(source).toMatch(
      /NSArray<NSNumber \*> \*before = ownWindows\(\);[\s\S]*image = capture\(width, height\);[\s\S]*after = ownWindows\(\);[\s\S]*isEqualToArray:after[\s\S]*coverPlan\(display, width, height, rects\)[\s\S]*encodePng\(picture\)/,
    )
    expect(source).toMatch(/attempt == 2\) fail\(@"The app's windows kept moving/)
  })
})

/**
 * The real helper, built from its source on macOS only, asked only for the screen's size and
 * for things it must refuse before any permission or the screen is touched.
 */
describe.runIf(process.platform === 'darwin')('macOS computer-use helper', () => {
  it('builds, reports the main display size and refuses what it may not do', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'tastecode-computer-test-'))
    folders.push(folder)
    const binary = path.join(folder, 'computer-helper')
    execFileSync(
      'xcrun',
      [
        'clang',
        '-fobjc-arc',
        '-fobjc-arc-exceptions',
        '-mmacosx-version-min=14.0',
        ...[
          'Foundation',
          'AppKit',
          'ApplicationServices',
          'Carbon',
          'CoreText',
          'ImageIO',
          'ScreenCaptureKit',
        ].flatMap((framework) => ['-framework', framework]),
        ...HELPER_SOURCES,
        '-o',
        binary,
      ],
      { stdio: 'ignore' },
    )
    const driver = new MacComputerDriver({ helperPath: binary, protectedPids: [process.pid] })
    drivers.push(driver)
    const screen = await driver.screen(signal())
    expect(screen.width).toBeGreaterThan(0)
    expect(screen.height).toBeGreaterThan(0)
    // An impossible picture size is refused before the screen is read.
    await expect(driver.screenshot({ width: 0, height: 0 }, signal())).rejects.toThrow(
      /bad picture size/,
    )
    // No list of the app's processes, no input at all.
    const unprotected = new MacComputerDriver({ helperPath: binary, protectedPids: [] })
    drivers.push(unprotected)
    await expect(unprotected.click({ x: 1, y: 1 }, 'left', 1, signal())).rejects.toThrow(
      /own windows are not known, so no input was sent/,
    )
  }, 120_000)
})

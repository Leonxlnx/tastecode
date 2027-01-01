import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { inflateSync } from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'
import { pictureSize } from './geometry.js'
import { windowsPowerShell } from '../windows-script.js'
import { OWN_WINDOW_REFUSED, WindowsComputerDriver } from './windows-driver.js'

/**
 * The real driver against the real screen, keyboard and mouse: only on a hosted CI runner,
 * whose desktop is a throwaway machine's. It never runs on a developer's computer, where it
 * would take a picture of their screen and click and type into whatever is open.
 */
const ON_CI_RUNNER =
  process.platform === 'win32' &&
  process.env['GITHUB_ACTIONS'] === 'true' &&
  process.env['RUNNER_OS'] === 'Windows'

/** A window of the test's own, on top, magenta, with one text box; Enter reports its text. */
const FORM = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class TestDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[TestDpi]::SetProcessDPIAware() | Out-Null
$form = New-Object System.Windows.Forms.Form
$form.Text = 'TasteCode computer-use test'
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(60, 60)
$form.Size = New-Object System.Drawing.Size(520, 360)
$form.BackColor = [System.Drawing.Color]::FromArgb(255, 0, 255)
$form.TopMost = $true
$box = New-Object System.Windows.Forms.TextBox
$box.Location = New-Object System.Drawing.Point(20, 20)
$box.Width = 440
$form.Controls.Add($box)
$box.Add_MouseDown({
  [Console]::Out.WriteLine('CLICK:' + $_.X + ',' + $_.Y)
  [Console]::Out.Flush()
})
$box.Add_KeyDown({
  if ($_.KeyCode -eq 'Return') {
    [Console]::Out.WriteLine('TEXT:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($box.Text)))
    [Console]::Out.Flush()
    $form.Close()
  }
})
$form.Add_Shown({
  $form.Activate()
  $at = $box.PointToScreen((New-Object System.Drawing.Point(10, 8)))
  $fill = $form.PointToScreen((New-Object System.Drawing.Point(250, 200)))
  [Console]::Out.WriteLine('SHOWN:' + $at.X + ',' + $at.Y + ',' + $fill.X + ',' + $fill.Y)
  [Console]::Out.Flush()
})
[System.Windows.Forms.Application]::Run($form)
`

/**
 * A stand-in for the desktop's computer-use pill (apps/desktop/src/main.ts): always on top,
 * never activated, click-through (WS_EX_TRANSPARENT on a layered window, what Electron's
 * setIgnoreMouseEvents sets) and excluded from screen capture (WDA_EXCLUDEFROMCAPTURE, what
 * setContentProtection sets on Windows). Lime, so a picture that shows it is easy to tell.
 * Arguments: x y width height, in physical pixels.
 */
const PILL = String.raw`
param([int]$x, [int]$y, [int]$w, [int]$h, [int]$plain = 0)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public class TestPill : Form {
  // A plain window of another program instead: opaque, captured, not click-through.
  public static bool Plain;
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint key, byte alpha, uint flags);
  public TestPill(int x, int y, int w, int h) {
    FormBorderStyle = FormBorderStyle.None;
    StartPosition = FormStartPosition.Manual;
    Location = new Point(x, y);
    Size = new Size(w, h);
    BackColor = Color.Lime;
    TopMost = true;
    ShowInTaskbar = false;
  }
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      CreateParams p = base.CreateParams;
      // WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOPMOST
      p.ExStyle |= Plain ? (0x08000000 | 0x8) : (0x20 | 0x80000 | 0x08000000 | 0x8);
      return p;
    }
  }
  protected override void OnHandleCreated(EventArgs e) {
    base.OnHandleCreated(e);
    if (!Plain) SetLayeredWindowAttributes(Handle, 0, 255, 2);
  }
  protected override void OnShown(EventArgs e) {
    base.OnShown(e);
    // WDA_EXCLUDEFROMCAPTURE
    bool excluded = Plain ? false : SetWindowDisplayAffinity(Handle, 0x11);
    Console.Out.WriteLine("PILL:" + excluded);
    Console.Out.Flush();
  }
}
'@
[TestPill]::SetProcessDPIAware() | Out-Null
[TestPill]::Plain = $plain -eq 1
[System.Windows.Forms.Application]::Run((New-Object TestPill($x, $y, $w, $h)))
`

/** RGB of one pixel of an 8-bit RGB or RGBA PNG, enough to see the test window on the screen. */
function pixelOf(png: Buffer, x: number, y: number): [number, number, number] {
  let offset = 8
  let width = 0
  let colorType = 0
  const data: Buffer[] = []
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    const body = png.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      colorType = body[9]!
      expect(body[8]).toBe(8)
    } else if (type === 'IDAT') data.push(body)
    offset += 12 + length
  }
  const channels = colorType === 6 ? 4 : 3
  expect([2, 6]).toContain(colorType)
  const raw = inflateSync(Buffer.concat(data))
  const stride = width * channels
  let previous = Buffer.alloc(stride)
  let row = Buffer.alloc(stride)
  for (let line = 0; line <= y; line += 1) {
    const filter = raw[line * (stride + 1)]!
    const source = raw.subarray(line * (stride + 1) + 1, (line + 1) * (stride + 1))
    row = Buffer.alloc(stride)
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? row[i - channels]! : 0
      const up = previous[i]!
      const upLeft = i >= channels ? previous[i - channels]! : 0
      const value = source[i]!
      let predicted = 0
      if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      }
      row[i] = (value + predicted) & 0xff
    }
    previous = row
  }
  return [row[x * channels]!, row[x * channels + 1]!, row[x * channels + 2]!]
}

/** Puts the real pointer elsewhere, from another process, as the user's own mouse would. */
function moveCursor(x: number, y: number) {
  execFileSync(windowsPowerShell(), [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${x}, ${y})`,
  ])
}

describe.runIf(ON_CI_RUNNER)('Windows computer use on a CI runner', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'tastecode-computer-ci-'))
  // No process of this test is the app here; the test's own window is protected only below.
  const driver = new WindowsComputerDriver({ helperDir: folder, protectedPids: [999_999_999] })
  const forms: ChildProcessWithoutNullStreams[] = []
  const guarded: WindowsComputerDriver[] = []
  afterAll(() => {
    driver.close()
    for (const other of guarded) other.close()
    for (const form of forms) form.kill()
    rmSync(folder, { recursive: true, force: true })
  })

  async function openForm() {
    const script = path.join(folder, 'test-window.ps1')
    writeFileSync(script, `﻿${FORM}`, 'utf8')
    const form = spawn(
      windowsPowerShell(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    )
    forms.push(form)
    const lines = createInterface({ input: form.stdout })
    const next = (prefix: string) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`no ${prefix} from the test window`)),
          30_000,
        )
        lines.on('line', (line) => {
          if (!line.startsWith(prefix)) return
          clearTimeout(timer)
          resolve(line.slice(prefix.length))
        })
      })
    const shown = (await next('SHOWN:')).split(',').map(Number)
    // Give the window a moment to paint.
    await new Promise((resolve) => setTimeout(resolve, 500))
    return { form, next, shown: shown as [number, number, number, number] }
  }

  async function openPill(x: number, y: number, width: number, height: number, plain = false) {
    const script = path.join(folder, 'test-pill.ps1')
    writeFileSync(script, `﻿${PILL}`, 'utf8')
    const pill = spawn(
      windowsPowerShell(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        String(x),
        String(y),
        String(width),
        String(height),
        plain ? '1' : '0',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    )
    forms.push(pill)
    const lines = createInterface({ input: pill.stdout })
    const excluded = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no PILL from the test pill')), 30_000)
      lines.on('line', (line) => {
        if (!line.startsWith('PILL:')) return
        clearTimeout(timer)
        resolve(line.slice('PILL:'.length))
      })
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    return { pill, excluded }
  }

  it("sees and clicks through the app's click-through, capture-excluded pill", async () => {
    const signal = new AbortController().signal
    const { next, shown } = await openForm()
    const [boxX, boxY, fillX, fillY] = shown
    // The pill lies over the text box and the window's fill, and its process is the "app".
    const { pill, excluded } = await openPill(
      boxX - 8,
      boxY - 8,
      fillX - boxX + 24,
      fillY - boxY + 24,
    )
    expect(excluded).toBe('True')
    const own = new WindowsComputerDriver({ helperDir: folder, protectedPids: [pill.pid!] })
    guarded.push(own)

    // The agent's picture does not show the pill: the magenta window is seen through it.
    const screen = await own.screen(signal)
    const picture = pictureSize(screen)
    const scale = screen.width / picture.width
    const shot = Buffer.from((await own.screenshot(picture, signal)).png, 'base64')
    const [r, g, b] = pixelOf(shot, Math.floor(fillX / scale), Math.floor(fillY / scale))
    expect(r).toBeGreaterThan(200)
    expect(g).toBeLessThan(60)
    expect(b).toBeGreaterThan(200)

    // Under the pill is not "the app's own window": the click reaches the text box.
    const clicked = next('CLICK:')
    await own.click({ x: boxX, y: boxY }, 'left', 1, signal)
    expect((await clicked).split(',').map(Number)).toEqual([10, 8])
    const reported = next('TEXT:')
    await own.type('through the pill', signal)
    await own.key({ modifiers: [], key: 'enter' }, signal)
    expect(Buffer.from(await reported, 'base64').toString('utf8')).toBe('through the pill')
    pill.kill()
  }, 90_000)

  it("covers the app's own windows in the agent's picture, and only those", async () => {
    const signal = new AbortController().signal
    const { form, next, shown } = await openForm()
    const [, , fillX, fillY] = shown
    // Another program's window beside the test window (the form is at 60,60, 520 x 360).
    const other = await openPill(700, 100, 300, 200, true)
    expect(other.excluded).toBe('False')
    // The test window's process stands in for the app.
    const own = new WindowsComputerDriver({ helperDir: folder, protectedPids: [form.pid!] })
    guarded.push(own)
    const screen = await own.screen(signal)
    const picture = pictureSize(screen)
    const scale = screen.width / picture.width
    const shot = Buffer.from((await own.screenshot(picture, signal)).png, 'base64')
    // The app's window is a plain grey box in the picture, no magenta left.
    const [r, g, b] = pixelOf(shot, Math.floor(fillX / scale), Math.floor(fillY / scale))
    expect([r, g, b]).toEqual([40, 40, 40])
    // The other program's window is seen as it is.
    const [lr, lg, lb] = pixelOf(shot, Math.floor(850 / scale), Math.floor(200 / scale))
    expect(lr).toBeLessThan(60)
    expect(lg).toBeGreaterThan(200)
    expect(lb).toBeLessThan(60)
    // The same request from a driver that protects nothing else shows the window: the cover is
    // the app's, not the screen's.
    const plain = Buffer.from((await driver.screenshot(picture, signal)).png, 'base64')
    const [mr, mg, mb] = pixelOf(plain, Math.floor(fillX / scale), Math.floor(fillY / scale))
    expect(mr).toBeGreaterThan(200)
    expect(mg).toBeLessThan(60)
    expect(mb).toBeGreaterThan(200)
    // For the review: the agent's picture, small, in the log.
    const small = { width: 640, height: Math.round((640 * screen.height) / screen.width) }
    console.log(`AGENT-PICTURE:${(await own.screenshot(small, signal)).png}`)
    const reported = next('TEXT:')
    await driver.key({ modifiers: [], key: 'enter' }, signal)
    await reported
    other.pill.kill()
  }, 90_000)

  it("sends no input to a window of the app's own processes", async () => {
    const signal = new AbortController().signal
    const { form, next, shown } = await openForm()
    const [boxX, boxY, fillX, fillY] = shown
    // The test window's process stands in for the app: its windows are protected.
    const own = new WindowsComputerDriver({ helperDir: folder, protectedPids: [form.pid!] })
    guarded.push(own)
    await expect(own.click({ x: boxX, y: boxY }, 'left', 1, signal)).rejects.toThrow(
      OWN_WINDOW_REFUSED,
    )
    await expect(own.scroll({ x: fillX, y: fillY }, 0, 1, signal)).rejects.toThrow(
      OWN_WINDOW_REFUSED,
    )
    // The test window has the keyboard focus (it activates itself when shown).
    await expect(own.type('must not arrive', signal)).rejects.toThrow(OWN_WINDOW_REFUSED)
    await expect(own.key({ modifiers: [], key: 'a' }, signal)).rejects.toThrow(OWN_WINDOW_REFUSED)
    // A driver that does not protect it reaches it: the text box got nothing.
    const reported = next('TEXT:')
    await driver.click({ x: boxX, y: boxY }, 'left', 1, signal)
    await driver.key({ modifiers: [], key: 'enter' }, signal)
    expect(Buffer.from(await reported, 'base64').toString('utf8')).toBe('')
  }, 90_000)

  it('sees its own window, clicks into it, types and presses keys', async () => {
    const signal = new AbortController().signal
    const { next, shown } = await openForm()
    const [boxX, boxY, fillX, fillY] = shown

    const screen = await driver.screen(signal)
    const picture = pictureSize(screen)
    const shot = await driver.screenshot(picture, signal)
    expect(shot.screen).toEqual(screen)
    const png = Buffer.from(shot.png, 'base64')
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG')
    const scale = screen.width / picture.width
    const [r, g, b] = pixelOf(png, Math.floor(fillX / scale), Math.floor(fillY / scale))
    // The magenta test window is in the picture, so the picture is of the screen.
    expect(r).toBeGreaterThan(200)
    expect(g).toBeLessThan(60)
    expect(b).toBeGreaterThan(200)

    const reported = next('TEXT:')
    // The pointer is somewhere else just before (as when the user moves the mouse): the click
    // still lands on the point it was aimed at, the text box's (10, 8).
    moveCursor(Math.floor(screen.width * 0.9), Math.floor(screen.height * 0.9))
    const clicked = next('CLICK:')
    await driver.click({ x: boxX, y: boxY }, 'left', 1, signal)
    expect((await clicked).split(',').map(Number)).toEqual([10, 8])
    await driver.type('replace me', signal)
    // A WinForms text box has no Ctrl+A; Home, then Shift+End, selects its text (a held key).
    await driver.key({ modifiers: [], key: 'home' }, signal)
    await driver.key({ modifiers: ['shift'], key: 'end' }, signal)
    await driver.type('Grüße 123 ✓', signal)
    // Characters that need Shift arrive as themselves, not as their key without it.
    await driver.key({ modifiers: [], key: '?' }, signal)
    await driver.key({ modifiers: [], key: '!' }, signal)
    await driver.scroll({ x: fillX, y: fillY }, 0, 2, signal)
    await driver.key({ modifiers: [], key: 'enter' }, signal)
    const text = Buffer.from(await reported, 'base64').toString('utf8')
    expect(text).toBe('Grüße 123 ✓?!')
  }, 90_000)
})

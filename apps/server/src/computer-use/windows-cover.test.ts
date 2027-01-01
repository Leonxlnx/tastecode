import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { windowsPowerShell } from '../windows-script.js'
import { WINDOWS_HELPER_SCRIPT } from './windows-helper.js'

/**
 * The cover math of the agent's screenshots (HarnessComputer.CoverPlan, Larger and SameRects in
 * windows-helper.ts) and how a character is pressed (Way). It compiles the helper's C# and calls only those pure functions: nothing
 * reads the screen or sends input.
 */
const onWindows = process.platform === 'win32'

type Rect = [left: number, top: number, right: number, bottom: number]
type Case = { screen: [number, number]; picture: [number, number]; windows: Rect[] }

let folder = ''

/** Runs PowerShell lines after compiling the helper; each line writes one JSON value. */
function run(lines: string[]): unknown[] {
  const source = WINDOWS_HELPER_SCRIPT.slice(0, WINDOWS_HELPER_SCRIPT.indexOf("\n'@") + 3)
  const script = `${source}
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing
${lines.map((line) => `[Console]::Out.WriteLine((ConvertTo-Json -Compress @(${line})))`).join('\n')}
`
  const file = path.join(folder, 'cover-plan.ps1')
  writeFileSync(file, `﻿${script}`, 'utf8')
  const out = execFileSync(
    windowsPowerShell(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
    { encoding: 'utf8' },
  )
  return out
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as unknown)
}

const ints = (values: number[]) => `[int[]]@(${values.join(', ') || ''})`

/** Each case's answer as [window, x, y, width, height] rectangles. */
function plans(cases: Case[]): number[][][] {
  const answers = run(
    cases.map(
      (c) =>
        `[HarnessComputer]::CoverPlan(${c.screen[0]}, ${c.screen[1]}, ${c.picture[0]}, ${c.picture[1]}, ${ints(c.windows.flat())})`,
    ),
  )
  return answers.map((answer) => {
    const numbers = (Array.isArray(answer) ? answer : []) as number[]
    const rects: number[][] = []
    for (let i = 0; i + 4 < numbers.length; i += 5) rects.push(numbers.slice(i, i + 5))
    return rects
  })
}

describe.runIf(onWindows)("the cover over the app's windows in the agent's picture", () => {
  folder = onWindows ? mkdtempSync(path.join(os.tmpdir(), 'tastecode-cover-')) : ''
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  it('covers each window whole: scaled, rounded outwards, clipped to the screen', () => {
    const [scaled, several, offScreen, offAll, none] = plans([
      // A 2560 x 1440 screen in a 1280 x 720 picture: (100,100)-(301,201) -> (50,50)-(151,101).
      { screen: [2560, 1440], picture: [1280, 720], windows: [[100, 100, 301, 201]] },
      // Several windows, overlapping or not: each is covered whole (whatever lies in front of
      // it is not asked: a see-through window there would otherwise leak the app).
      {
        screen: [1920, 1080],
        picture: [1920, 1080],
        windows: [
          [0, 0, 200, 200],
          [100, 100, 400, 300],
          [1800, 1000, 2100, 1200],
        ],
      },
      // Partly off the main screen (a maximized window's frame, a window on the edge).
      { screen: [1920, 1080], picture: [1280, 720], windows: [[-60, -30, 300, 150]] },
      // Wholly on another monitor: nothing on this picture.
      { screen: [1920, 1080], picture: [1280, 720], windows: [[-1900, 0, -100, 900]] },
      // No window of the app.
      { screen: [1920, 1080], picture: [1280, 720], windows: [] },
    ])
    expect(scaled).toEqual([[0, 50, 50, 101, 51]])
    expect(several).toEqual([
      [0, 0, 0, 200, 200],
      [1, 100, 100, 300, 200],
      [2, 1800, 1000, 120, 80],
    ])
    expect(offScreen).toEqual([[0, 0, 0, 200, 100]])
    expect(offAll).toEqual([])
    expect(none).toEqual([])
  }, 60_000)

  it("takes the larger of the window rectangle and DWM's frame, and tells changed lists apart", () => {
    const [larger, inside, same, moved, shorter] = run([
      // After a scale change GetWindowRect may be virtualized (smaller, shifted) while the DWM
      // frame is physical: the cover holds both.
      `[HarnessComputer]::Larger(${ints([100, 100, 500, 400])}, ${ints([90, 120, 640, 480])})`,
      `[HarnessComputer]::Larger(${ints([0, 0, 800, 600])}, ${ints([7, 0, 793, 593])})`,
      `[HarnessComputer]::SameRects(${ints([1, 2, 3, 4])}, ${ints([1, 2, 3, 4])})`,
      `[HarnessComputer]::SameRects(${ints([1, 2, 3, 4])}, ${ints([1, 2, 3, 5])})`,
      `[HarnessComputer]::SameRects(${ints([1, 2, 3, 4])}, ${ints([])})`,
    ])
    expect(larger).toEqual([90, 100, 640, 480])
    expect(inside).toEqual([0, 0, 800, 600])
    expect(same).toEqual([true])
    expect(moved).toEqual([false])
    expect(shorter).toEqual([false])
  }, 60_000)

  it('presses a character with what this keyboard needs for it', () => {
    // What VkKeyScan answers: on a German keyboard "/" is 7 with Shift (0x137) and "@" is Q with
    // AltGr (0x651); "." needs nothing (0xBE).
    const way = (character: string, scan: number, held: boolean) =>
      `[HarnessComputer]::Way('${character}', ${scan}, $${held})`
    const refused = `$(try { ${way('@', 0x651, true)} } catch { $_.Exception.InnerException.Message })`
    const answers = run([
      // Ctrl+/ was Ctrl+7, and a "?" alone the key without Shift.
      way('/', 0x137, true),
      way('/', 0x137, false),
      way('@', 0x651, false),
      way('.', 0xbe, true),
      way('.', 0xbe, false),
      // A letter or a digit in a shortcut is its key, also where the keyboard types it with Shift.
      way('1', 0x131, true),
      way('1', 0x131, false),
      // No key for it here: typed as text.
      way('a', -1, false),
      refused,
    ])
    expect(answers.slice(0, 8).flat()).toEqual([
      'shift',
      'text',
      'text',
      'key',
      'key',
      'key',
      'text',
      'text',
    ])
    expect(answers[8]).toEqual([expect.stringContaining('cannot press "@" together')])
  }, 60_000)
})

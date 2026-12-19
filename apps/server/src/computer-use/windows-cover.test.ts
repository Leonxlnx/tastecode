import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { windowsPowerShell } from './windows-driver.js'
import { WINDOWS_HELPER_SCRIPT } from './windows-helper.js'

/**
 * The cover math of the agent's screenshots (HarnessComputer.CoverPlan in windows-helper.ts):
 * which parts of the picture hide the app's own windows. It compiles the helper's C# and calls
 * only that pure function: nothing reads the screen or sends input.
 */
const onWindows = process.platform === 'win32'

type Window = [left: number, top: number, right: number, bottom: number, own: 0 | 1, opaque: 0 | 1]
type Case = { screen: [number, number]; picture: [number, number]; windows: Window[] }

/** Each case's answer as [window, x, y, width, height] rectangles, sorted. */
function plans(cases: Case[]): number[][][] {
  const source = WINDOWS_HELPER_SCRIPT.slice(0, WINDOWS_HELPER_SCRIPT.indexOf("\n'@") + 3)
  const calls = cases
    .map(
      (c) =>
        `$all += ,@([HarnessComputer]::CoverPlan(${c.screen[0]}, ${c.screen[1]}, ${c.picture[0]}, ${c.picture[1]}, [int[]]@(${c.windows.flat().join(', ') || '@()'})))`,
    )
    .join('\n')
  const script = `${source}
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing
$all = @()
${calls}
[Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 3 @($all | ForEach-Object { ,@($_) })))
`
  const file = path.join(folder, 'cover-plan.ps1')
  writeFileSync(file, `﻿${script}`, 'utf8')
  const out = execFileSync(
    windowsPowerShell(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
    { encoding: 'utf8' },
  )
  const flat = JSON.parse(out.trim()) as Array<number[] | number | null>
  return flat.map((answer) => {
    const numbers = Array.isArray(answer) ? answer : answer === null ? [] : [answer]
    const rects: number[][] = []
    for (let i = 0; i + 4 < numbers.length; i += 5) rects.push(numbers.slice(i, i + 5))
    return rects.sort((a, b) => a.join(',').localeCompare(b.join(',')))
  })
}

let folder = ''

describe.runIf(onWindows)("the cover over the app's windows in the agent's picture", () => {
  folder = onWindows ? mkdtempSync(path.join(os.tmpdir(), 'tastecode-cover-')) : ''
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  it('scales to the picture, rounds outwards, clips to the screen and lets windows in front win', () => {
    const [scaled, behind, seeThrough, offScreen, ownInFront, none] = plans([
      // A 2560 x 1440 screen in a 1280 x 720 picture: (100,100)-(301,201) -> (50,50)-(151,101).
      { screen: [2560, 1440], picture: [1280, 720], windows: [[100, 100, 301, 201, 1, 1]] },
      // Another program's opaque window in front hides the app's window's top left.
      {
        screen: [1920, 1080],
        picture: [1920, 1080],
        windows: [
          [0, 0, 200, 200, 0, 1],
          [100, 100, 400, 300, 1, 1],
        ],
      },
      // A layered (maybe see-through) window in front hides nothing: all of the app is covered.
      {
        screen: [1920, 1080],
        picture: [1920, 1080],
        windows: [
          [0, 0, 200, 200, 0, 0],
          [100, 100, 400, 300, 1, 1],
        ],
      },
      // Partly off the main screen: only what is on it.
      { screen: [1920, 1080], picture: [1280, 720], windows: [[-60, -30, 300, 150, 1, 1]] },
      // Two of the app's windows, one in front of another program's window: that one stays seen.
      {
        screen: [1920, 1080],
        picture: [1920, 1080],
        windows: [
          [10, 10, 110, 60, 1, 1],
          [500, 500, 700, 600, 0, 1],
          [1800, 1000, 2100, 1200, 1, 1],
        ],
      },
      // No window of the app: nothing is covered.
      { screen: [1920, 1080], picture: [1280, 720], windows: [[0, 0, 1920, 1080, 0, 1]] },
    ])
    expect(scaled).toEqual([[0, 50, 50, 101, 51]])
    expect(behind).toEqual([
      [1, 100, 200, 300, 100],
      [1, 200, 100, 200, 100],
    ])
    expect(seeThrough).toEqual([[1, 100, 100, 300, 200]])
    expect(offScreen).toEqual([[0, 0, 0, 200, 100]])
    expect(ownInFront).toEqual([
      [0, 10, 10, 100, 50],
      [2, 1800, 1000, 120, 80],
    ])
    expect(none).toEqual([])
  }, 60_000)
})

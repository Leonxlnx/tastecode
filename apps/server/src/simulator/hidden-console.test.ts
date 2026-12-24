import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { withHiddenConsoles } from './hidden-console.js'

// The windows themselves are counted in packages/proc/src/console-windows.test.ts.
it('detaches no emulator and hides the console of every start in a simulator tool', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'hidden-console-'))
  try {
    // Notes each start instead of doing it. The person's own NODE_OPTIONS load it, and are kept.
    const recorder = path.join(folder, 'recorder.cjs')
    writeFileSync(
      recorder,
      `require('node:child_process').ChildProcess.prototype.spawn = ({ file, detached, windowsHide }) =>
  console.log(JSON.stringify([file, Boolean(detached), windowsHide]))`,
    )
    const tool = path.join(folder, 'tool.mjs')
    writeFileSync(
      tool,
      `import { execFile, spawn } from 'node:child_process'
spawn('C:\\\\sdk\\\\emulator\\\\emulator.exe', ['-avd', 'Phone'], { detached: true, stdio: 'ignore' })
spawn('emulator', ['-avd', 'Phone'], { detached: true, windowsHide: true })
spawn('node', ['daemon.js'], { detached: true })
execFile('adb', ['devices'])`,
    )
    const env = {
      ...process.env,
      NODE_OPTIONS: `--require "${recorder.replaceAll('\\', '/')}"`,
    }
    const result = spawnSync(process.execPath, [tool], {
      encoding: 'utf8',
      env: withHiddenConsoles(env, 'win32'),
      windowsHide: true,
    })
    expect(result.stderr).toBe('')
    expect(
      result.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown),
    ).toEqual([
      ['C:\\sdk\\emulator\\emulator.exe', false, true],
      ['emulator', false, true],
      ['node', true, true],
      ['adb', false, true],
    ])
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10 })
  }
})

it('changes nothing on macOS and Linux, where no console has a window', () => {
  const env = { PATH: '/usr/bin' }
  expect(withHiddenConsoles(env, 'darwin')).toBe(env)
})

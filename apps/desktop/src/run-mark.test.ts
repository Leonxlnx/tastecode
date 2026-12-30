import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LAST_RUN_LIMIT_MS, RunMark } from './run-mark.js'

let folder: string
let file: string
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'run-mark-'))
  file = path.join(folder, 'app-running.json')
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const run = (build = '1.0.0 7') => new RunMark(file, build)

it('finds a run that never quit, and only that', () => {
  const first = run()
  expect(first.begin()).toBe(false)
  first.quit()
  expect(existsSync(file)).toBe(false)
  expect(run().begin()).toBe(false)
  // That one ended without a quit, and so did the one that found it.
  expect(run().begin()).toBe(true)
  const last = run()
  expect(last.begin()).toBe(true)
  last.quit()
  expect(run().begin()).toBe(false)
})

it('finds the run of another build: an installer ended it, or it quit for its update', () => {
  run('1.0.0').begin()
  expect(run('1.0.1').begin()).toBe(true)
  // Written for a version that kept no mark, by what installs over it.
  writeFileSync(file, '{"build":"before the update"}')
  expect(run('1.0.1').begin()).toBe(true)
})

it('forgets a run that ended long ago, counted from its last sign of life', () => {
  let clock = Date.now()
  const at = () => new RunMark(file, '1.0.0 7', () => clock)
  const long = at()
  long.begin()
  clock += LAST_RUN_LIMIT_MS
  long.alive()
  clock += LAST_RUN_LIMIT_MS - 60_000
  expect(at().begin()).toBe(true)
  clock += LAST_RUN_LIMIT_MS + 60_000
  expect(at().begin()).toBe(false)
})

it('stays away once the app quits', () => {
  const quitting = run()
  quitting.begin()
  quitting.quit()
  quitting.alive()
  expect(existsSync(file)).toBe(false)
})

it('claims nothing from a damaged mark, and gets over a folder that is not there', () => {
  for (const damaged of ['', '\0\0\0', 'null', '[]', '{}', '"1.0.0 7"', '{"build":7}']) {
    writeFileSync(file, damaged)
    expect(run().begin()).toBe(false)
  }
  const nowhere = new RunMark(path.join(folder, 'gone', 'mark.json'), '1.0.0 7')
  expect(nowhere.begin()).toBe(false)
  expect(() => nowhere.quit()).not.toThrow()
})

// A quit: app-update-quit.test.ts. Main's own code, without importing main.ts and starting Electron.
const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')

it('is taken away when Windows shuts down, which asks no app to quit', () => {
  const line = main.split('\n').find((one) => one.includes("'session-end'"))!
  const runMark = { quit: vi.fn() }
  const listeners = new Map<string, () => void>()
  const window = { on: (name: string, listener: () => void) => listeners.set(name, listener) }
  vm.runInNewContext(line, { window, runMark })
  listeners.get('session-end')!()
  expect(runMark.quit).toHaveBeenCalledOnce()
})

it('is looked for as the app starts its own server, and kept fresh', () => {
  const start = main.indexOf('function startOwnedServer(): boolean {')
  const source = main.slice(start, main.indexOf('\n}\n', start))
  expect(source).toContain('afterCrash: runMark.begin(),')
  // The server of `pnpm dev` is nobody's to go on with.
  expect(source.indexOf('if (devServer || serverSupervisor) return true')).toBeGreaterThan(0)
  expect(main).toMatch(/setInterval\(\(\) => \{\s+sampleServerMemory\(\)\s+runMark\.alive\(\)/)
})

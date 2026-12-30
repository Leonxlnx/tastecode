import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { IPty, spawn as Spawn } from 'node-pty'
import { OWN_VARIABLES } from '@harness/proc/own-environment'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { launchCrashAgent } from '../crash-agent'
import { TerminalShells } from './terminals'
import { openInBrowser, runTool, toolFolders } from './tools'

vi.mock('node:child_process', async (actual) => {
  const real = await actual<typeof import('node:child_process')>()
  return { ...real, spawn: vi.fn(real.spawn), execFile: vi.fn(real.execFile) }
})

let root = ''
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'own-environment-'))
  // As the app starts this process, and as it may have been started itself.
  for (const name of OWN_VARIABLES) vi.stubEnv(name, `${name} of the app`)
  vi.stubEnv('HARNESS_HOST_DATA_DIR', path.join(root, 'data'))
  vi.stubEnv('PROJECT_SETTING', 'kept')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.mocked(spawn).mockClear()
  vi.mocked(execFile).mockClear()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const expectNothing = (env: NodeJS.ProcessEnv | undefined) => {
  // Without one of its own a program gets this process's.
  const names = Object.keys(env ?? process.env).map((name) => name.toUpperCase())
  expect(names.filter((name) => OWN_VARIABLES.includes(name))).toEqual([])
  expect(env?.['PROJECT_SETTING']).toBe('kept')
}

describe('what the app hands on about itself', () => {
  it('is nothing to a terminal or a script of a project', () => {
    const term = { onExit: () => ({ dispose: () => {} }) } as unknown as IPty
    const start = vi.fn(
      (_file: string, _args: string[] | string, _how: { env: NodeJS.ProcessEnv }) => term,
    )
    const shells = new TerminalShells(start as unknown as typeof Spawn, () => 'shell')
    shells.open({ cols: 80, rows: 24, cwd: root })
    shells.open({ cols: 80, rows: 24, cwd: root, run: 'pnpm run dev' })
    expect(start).toHaveBeenCalledTimes(2)
    for (const [, , how] of start.mock.calls) expectNothing(how.env)
  })

  it('is nothing to a tool, though it was found with the whole environment', async () => {
    const { stdout } = await runTool(
      { file: process.execPath, shim: false, env: { ...process.env } },
      ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
    )
    expectNothing(JSON.parse(stdout))
  })

  it.skipIf(process.platform === 'win32')('is nothing to the login shell', async () => {
    const script = path.join(root, 'noted.cjs')
    const noted = path.join(root, 'noted.json')
    writeFileSync(
      script,
      `require('node:fs').writeFileSync(${JSON.stringify(noted)}, JSON.stringify(process.env))`,
    )
    const shell = path.join(root, 'shell')
    writeFileSync(shell, `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`)
    chmodSync(shell, 0o755)
    vi.stubEnv('SHELL', shell)
    await toolFolders()
    expectNothing(JSON.parse(readFileSync(noted, 'utf8')))
  })

  it('is nothing to the browser it opens a page in', () => {
    vi.mocked(execFile).mockReturnValueOnce({} as ChildProcess)
    expect(openInBrowser('https://example.com/')).toBe(true)
    const [, , how] = vi.mocked(execFile).mock.calls[0] as unknown as [
      string,
      string[],
      { env?: NodeJS.ProcessEnv },
    ]
    expectNothing(how.env)
  })

  it.skipIf(process.platform === 'linux')(
    'is nothing to the agent it opens after a crash',
    async () => {
      // Never the real one: it opens a window.
      vi.mocked(spawn).mockImplementationOnce(() => {
        const child = Object.assign(new EventEmitter(), { unref: () => {} })
        setImmediate(() => child.emit('spawn'))
        return child as unknown as ChildProcess
      })
      await launchCrashAgent(
        'codex',
        { name: 'Error', message: 'gone', stack: '', componentStack: '' },
        {
          appVersion: '0.0.0',
          electronVersion: '0',
          chromeVersion: '0',
          platform: process.platform,
          osRelease: '0',
          arch: process.arch,
          time: '',
          diagnosticsLog: undefined,
        },
      )
      const how = vi.mocked(spawn).mock.calls[0]![2]
      rmSync(String(how.cwd), { recursive: true, force: true })
      expectNothing(how.env)
    },
  )
})

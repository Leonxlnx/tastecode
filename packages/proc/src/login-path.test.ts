import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { desktopPath, noteLoginPath } from './desktop-path.js'
import { isInstalled } from './index.js'
import { expireLoginPath, refreshLoginPath, type LoginShell } from './login-path.js'

const roots: string[] = []
const folder = () => {
  const made = mkdtempSync(path.join(os.tmpdir(), 'harness-login-path-'))
  roots.push(made)
  return made
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  expireLoginPath()
  noteLoginPath([])
})

/** A shell that greets, and then has this PATH. */
const shell = (value: string) =>
  vi.fn<LoginShell>(async (_shell, script) => {
    const mark = /^echo (\S+);/.exec(script)![1]!
    return `Welcome back!\n${mark}\n${value}\n${mark}\n`
  })
const DOCK = '/usr/bin:/bin:/usr/sbin:/sbin'
const ask = (run: LoginShell, home = '/Users/someone', SHELL = '/bin/zsh') =>
  refreshLoginPath({ platform: 'darwin', env: { SHELL, HOME: home }, home, run })

describe('refreshLoginPath', () => {
  it("adds the folders only the person's shell knows, behind the ones found here", async () => {
    const run = shell('/opt/homebrew/bin:/Users/someone/tools:.:here/bin:/usr/bin:/bin')
    await expect(ask(run)).resolves.toBe(true)

    const options = { platform: 'darwin', home: '/Users/someone', env: {} } as const
    const entries = desktopPath(DOCK, options).split(':')
    const own = entries.indexOf('/Users/someone/tools')
    expect(own).toBeGreaterThan(entries.indexOf('/opt/homebrew/bin'))
    expect(own).toBeLessThan(entries.indexOf('/usr/bin'))
    // Those would name another folder for each program.
    expect(entries).not.toContain('.')
    expect(entries).not.toContain('here/bin')
    // A PATH from a terminal keeps its order.
    const inherited = desktopPath('/custom:/usr/bin', { ...options, platform: 'linux' }).split(':')
    expect(inherited.slice(0, 2)).toEqual(['/custom', '/usr/bin'])
    expect(inherited).toContain('/Users/someone/tools')
  })

  it('puts them on the PATH of this process too, for what starts with it as it is', async () => {
    const env = { SHELL: '/bin/zsh', HOME: '/Users/someone', PATH: DOCK }
    const run = shell('/Users/someone/tools:/usr/bin')
    await refreshLoginPath({ platform: 'darwin', env, home: env.HOME, run })
    expect(env.PATH.split(':')).toContain('/Users/someone/tools')
  })

  it('asks once, and again after a file the shell starts with changed', async () => {
    const home = folder()
    writeFileSync(path.join(home, '.zprofile'), '')
    const run = shell('/a')
    await Promise.all([ask(run, home), ask(run, home)])
    await ask(run, home)
    expect(run).toHaveBeenCalledTimes(1)
    utimesSync(path.join(home, '.zprofile'), 2_000_000_000, 2_000_000_000)
    await ask(run, home)
    expect(run).toHaveBeenCalledTimes(2)
    expireLoginPath()
    await ask(run, home)
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('asks a shell again that was too slow, after a while and ever more rarely', async () => {
    vi.useFakeTimers()
    try {
      const run = shell('/Users/someone/tools')
      run.mockRejectedValueOnce(new Error('too slow')).mockRejectedValueOnce(new Error('too slow'))
      await expect(ask(run)).resolves.toBe(false)
      await expect(ask(run)).resolves.toBe(false)
      expect(run).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(60_000)
      await expect(ask(run)).resolves.toBe(false)
      vi.advanceTimersByTime(60_000)
      await ask(run)
      expect(run).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(60_000)
      await expect(ask(run)).resolves.toBe(true)
      expect(run).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('changes nothing where the shell fails or says nothing, and is not for Windows', async () => {
    await ask(shell('/a'))
    expireLoginPath()
    await expect(ask(async () => 'no such option\n')).resolves.toBe(false)
    expireLoginPath()
    await expect(ask(async () => Promise.reject(new Error('gone')))).resolves.toBe(false)
    expect(desktopPath(DOCK, { platform: 'darwin', home: '/h', env: {} }).split(':')).toContain(
      '/a',
    )
    const run = shell('/b')
    expireLoginPath()
    await refreshLoginPath({ platform: 'win32', env: { SHELL: '/bin/zsh' }, run })
    await refreshLoginPath({ platform: 'darwin', env: { SHELL: 'zsh' }, run })
    expect(run).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')(
    'finds a program in a folder that only the start files of a real shell name',
    { timeout: 30_000 },
    async () => {
      const home = folder()
      const tools = path.join(home, 'my tools')
      mkdirSync(tools)
      const command = `harness-login-path-${process.pid}`
      writeFileSync(path.join(tools, command), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      // Something it leaves running holds its output open.
      const file = `echo Hello\nsleep 20 &\nexport PATH="$HOME/my tools:$PATH"\n`
      writeFileSync(path.join(home, '.bash_profile'), file)
      const env = { SHELL: '/bin/bash', HOME: home, PATH: '/usr/bin:/bin' }

      await expect(isInstalled(command, env)).resolves.toBe(false)
      await expect(refreshLoginPath({ env, home })).resolves.toBe(true)
      await expect(isInstalled(command, env)).resolves.toBe(true)
    },
  )
})

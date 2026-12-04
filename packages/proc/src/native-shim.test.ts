import { openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { invalidateCommandCache, nativeShimTarget, spawnCli } from './cli.js'
import { spawnOwned } from './kill.js'
import { cliPath } from './updates.js'

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    openSync: vi.fn(fs.openSync),
    readFileSync: vi.fn(fs.readFileSync),
    readSync: vi.fn(fs.readSync),
  }
})
vi.mock('./kill.js', () => ({ spawnOwned: vi.fn() }))

// npm 10/11 cmd-shim output for a package whose bin is a Windows executable,
// copied from the opencode.cmd that `npm i -g opencode-ai` wrote on Windows 11.
const NATIVE_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe"   %*',
  '',
].join('\r\n')

// The same generator's shim for a node script (codex.cmd from @openai/codex), which must
// keep going through cmd.
const NODE_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  '',
].join('\r\n')

const folders: string[] = []
afterEach(async () => {
  invalidateCommandCache()
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })))
})

async function npmFolder(files: Record<string, string>) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'harness-shim-'))
  folders.push(folder)
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await writeFile(path.join(folder, name), content)
  }
  return { folder, env: { ...process.env, PATH: folder, Path: folder, PATHEXT: '.EXE;.CMD' } }
}

describe.runIf(process.platform === 'win32')('npm native shim target', () => {
  const claudeBin = 'node_modules/@anthropic-ai/claude-code/bin/claude.exe'
  const claudeShim = NATIVE_SHIM.replace(
    'opencode-ai\\bin\\opencode.exe',
    '@anthropic-ai\\claude-code\\bin\\claude.exe',
  )
  const startClaude = (folder: string) => {
    spawnCli('claude', ['--stdio'], { env: { PATH: folder }, replaceEnv: true, nativeShim: 'exe' })
    return vi.mocked(spawnOwned).mock.lastCall?.[0]
  }

  it('starts the executable behind the Claude native shim', async () => {
    const { folder } = await npmFolder({ 'claude.cmd': claudeShim, [claudeBin]: 'MZ' })
    expect(startClaude(folder)).toBe(path.join(folder, claudeBin))
  })

  it('leaves a Claude shim with additional commands on cmd', async () => {
    const { folder } = await npmFolder({ 'claude.cmd': claudeShim, [claudeBin]: 'MZ' })
    expect(startClaude(folder)).toBe(path.join(folder, claudeBin))
    await writeFile(
      path.join(folder, 'claude.cmd'),
      claudeShim.replace('SETLOCAL', 'SETLOCAL\r\nSET CONFIG=custom'),
    )
    expect(startClaude(folder)).toBe('cmd.exe')
  })

  it('bounds synchronous reads of oversized npm shims', async () => {
    const { folder } = await npmFolder({
      'claude.cmd': claudeShim + ' '.repeat(2 * 1024 * 1024),
      [claudeBin]: 'MZ',
    })
    vi.mocked(readFileSync).mockClear()
    vi.mocked(readSync).mockClear()
    const command = startClaude(folder)
    expect(readFileSync).not.toHaveBeenCalled()
    for (const { value } of vi.mocked(readSync).mock.results)
      expect(value).toBeLessThanOrEqual(4097)
    expect(command).toBe('cmd.exe')
  })

  it('bounds a shim that grows between stat and open', async () => {
    const { folder } = await npmFolder({ 'claude.cmd': claudeShim, [claudeBin]: 'MZ' })
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    vi.mocked(openSync).mockImplementationOnce((file, flags) => {
      writeFileSync(file, claudeShim + ' '.repeat(2 * 1024 * 1024))
      return fs.openSync(file, flags)
    })
    vi.mocked(readSync).mockClear()
    try {
      expect(startClaude(folder)).toBe('cmd.exe')
      expect(vi.mocked(readSync).mock.results.map(({ value }) => value)).toEqual([
        Buffer.byteLength(claudeShim) + 1,
      ])
    } finally {
      vi.mocked(openSync).mockReset()
    }
  })

  it('reuses the shim probe until its size or modification time changes', async () => {
    const { folder } = await npmFolder({ 'claude.cmd': claudeShim, [claudeBin]: 'MZ' })
    expect(startClaude(folder)).toBe(path.join(folder, claudeBin))
    vi.mocked(readFileSync).mockClear()
    vi.mocked(readSync).mockClear()
    expect(startClaude(folder)).toBe(path.join(folder, claudeBin))
    expect(readFileSync).not.toHaveBeenCalled()
    expect(readSync).not.toHaveBeenCalled()
  })

  it('finds the executable a native npm shim forwards to', async () => {
    const { folder, env } = await npmFolder({
      'opencode.cmd': NATIVE_SHIM,
      'node_modules/opencode-ai/bin/opencode.exe': 'MZ',
    })
    await expect(nativeShimTarget('opencode', env)).resolves.toBe(
      path.win32.join(folder, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
    )
  })

  it('keeps a node script shim, an edited shim and a missing target on cmd', async () => {
    const { env } = await npmFolder({
      'codex.cmd': NODE_SHIM,
      'edited.cmd': NATIVE_SHIM.replace('SETLOCAL', 'SETLOCAL\r\nSET OPENCODE_FLAG=1'),
      'gone.cmd': NATIVE_SHIM,
    })
    await expect(nativeShimTarget('codex', env)).resolves.toBeUndefined()
    await expect(nativeShimTarget('edited', env)).resolves.toBeUndefined()
    await expect(nativeShimTarget('gone', env)).resolves.toBeUndefined()
    await expect(nativeShimTarget('missing', env)).resolves.toBeUndefined()
  })
})

describe.runIf(process.platform === 'win32')('cli path behind an npm shim', () => {
  it('follows a global npm shim into node_modules, as a POSIX symlink resolves', async () => {
    const { folder, env } = await npmFolder({
      // npm also writes an extension-less sh shim beside the .cmd one; the launcher never
      // runs it, and its own path says nothing about the install.
      'tc-test-native': '#!/bin/sh\nexec node "$basedir/x" "$@"\n',
      'tc-test-native.cmd': NATIVE_SHIM.replace(
        'opencode-ai\\bin\\opencode.exe',
        '@anthropic-ai\\claude-code\\bin\\claude.exe',
      ),
      'node_modules/@anthropic-ai/claude-code/bin/claude.exe': 'MZ',
      'tc-test-node': '#!/bin/sh\n',
      'tc-test-node.cmd': NODE_SHIM,
      'node_modules/@openai/codex/bin/codex.js': '',
      'tc-test-gone.cmd': NODE_SHIM.replace('@openai\\codex', '@gone\\cli'),
    })
    const inside = (...parts: string[]) => realpath(path.join(folder, 'node_modules', ...parts))

    await expect(cliPath('tc-test-native', env)).resolves.toBe(
      await inside('@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    )
    await expect(cliPath('tc-test-node', env)).resolves.toBe(
      await inside('@openai', 'codex', 'bin', 'codex.js'),
    )
    // A shim whose target is gone is still the command that runs.
    await expect(cliPath('tc-test-gone', env)).resolves.toBe(
      await realpath(path.join(folder, 'tc-test-gone.cmd')),
    )
  })
})

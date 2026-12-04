import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { invalidateCommandCache, nativeShimTarget, spawnCli } from './cli.js'
import { spawnOwned } from './kill.js'
import { cliPath } from './updates.js'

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

// The same generator's Node shim from an npm install of @openai/codex.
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
  const pkg = 'node_modules/@openai/codex'
  const platformPackage = `node_modules/@openai/codex-win32-${process.arch}`
  it.each([
    ['nested', `${pkg}/${platformPackage}`],
    ['hoisted', platformPackage],
    ['bundled', pkg],
  ])('resolves a %s Codex npm binary with its launcher environment', async (_layout, prefix) => {
    const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
    const vendor = `${prefix}/vendor/${triple}/bin/codex.exe`
    const { folder } = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${pkg}/bin/codex.js`]: '',
      [vendor]: 'MZ',
    })
    const env = { PATH: folder, USERPROFILE: folder, CODEX_MANAGED_BY_BUN: '1' }
    spawnCli('codex', ['app-server'], { env, replaceEnv: true, nativeShim: 'codex' })
    const call = vi.mocked(spawnOwned).mock.lastCall
    expect(call?.[0]).toBe(path.join(folder, vendor))
    expect(call?.[2]?.env).toEqual({
      PATH: folder,
      USERPROFILE: folder,
      CODEX_MANAGED_BY_NPM: '1',
      // The npm launcher canonicalises with realpathSync, which keeps 8.3 short names on Windows.
      CODEX_MANAGED_PACKAGE_ROOT: realpathSync(path.join(folder, pkg)),
    })
  })

  it('starts the executable behind the Claude native shim', async () => {
    const bin = 'node_modules/@anthropic-ai/claude-code/bin/claude.exe'
    const { folder } = await npmFolder({
      'claude.cmd': NATIVE_SHIM.replace(
        'opencode-ai\\bin\\opencode.exe',
        '@anthropic-ai\\claude-code\\bin\\claude.exe',
      ),
      [bin]: 'MZ',
    })
    spawnCli('claude', ['--stdio'], { env: { PATH: folder }, replaceEnv: true, nativeShim: 'exe' })
    expect(vi.mocked(spawnOwned).mock.lastCall?.[0]).toBe(path.join(folder, bin))
  })

  it('keeps an edited Codex shim in charge of its own environment', async () => {
    const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
    const vendor = `node_modules/@openai/codex/vendor/${triple}/bin/codex.exe`
    const { folder } = await npmFolder({
      'codex.cmd': NODE_SHIM.replace('GOTO start', 'SET CUSTOM_CONFIG=work\r\nGOTO start'),
      [vendor]: 'MZ',
    })
    spawnCli('codex', [], { env: { PATH: folder }, replaceEnv: true, nativeShim: 'codex' })
    expect(vi.mocked(spawnOwned).mock.lastCall?.[0]).toBe('cmd.exe')
  })

  it('keeps a Codex shim when its vendor executable is missing', async () => {
    const { folder } = await npmFolder({
      'codex.cmd': NODE_SHIM,
      'node_modules/@openai/codex/bin/codex.js': '',
    })
    const env = { PATH: folder }
    spawnCli('codex', ['app-server'], { env, replaceEnv: true, nativeShim: 'codex' })
    expect(vi.mocked(spawnOwned).mock.lastCall).toEqual([
      'cmd.exe',
      expect.anything(),
      expect.objectContaining({ env, windowsVerbatimArguments: true }),
    ])
  })

  it('starts the Codex that comes first on PATH, as a terminal would', async () => {
    const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
    const vendor = `node_modules/@openai/codex/vendor/${triple}/bin/codex.exe`
    const { folder } = await npmFolder({
      'codex.cmd': NODE_SHIM,
      'node_modules/@openai/codex/bin/codex.js': '',
      [vendor]: 'MZ',
      'standalone/codex.exe': 'MZ',
    })
    const dir = path.join(folder, 'standalone')

    spawnCli('codex', [], {
      env: { Path: [folder, dir].join(path.delimiter) },
      replaceEnv: true,
      nativeShim: 'codex',
    })
    expect(vi.mocked(spawnOwned).mock.lastCall?.[0]).toBe(path.join(folder, vendor))

    invalidateCommandCache()
    const env = { Path: [dir, folder].join(path.delimiter) }
    spawnCli('codex', [], { env, replaceEnv: true, nativeShim: 'codex' })
    expect(vi.mocked(spawnOwned).mock.lastCall).toEqual([
      path.join(dir, 'codex.EXE'),
      [],
      expect.objectContaining({ env }),
    ])
  })

  it('leaves a Claude shim with additional commands on cmd', async () => {
    const { folder } = await npmFolder({
      'claude.cmd': NATIVE_SHIM.replace('SETLOCAL', 'SETLOCAL\r\nSET CONFIG=custom'),
    })
    spawnCli('claude', [], { env: { PATH: folder }, replaceEnv: true, nativeShim: 'exe' })
    expect(vi.mocked(spawnOwned).mock.lastCall?.[0]).toBe('cmd.exe')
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

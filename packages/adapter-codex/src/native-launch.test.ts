import { createHash } from 'node:crypto'
import fs, { realpathSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { invalidateCommandCache } from '@harness/proc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { codexNpmLaunch } from './native-launch.js'
import {
  NPM_CODEX_SHIM as NODE_SHIM,
  STOCK_CODEX_LAUNCHER,
  codexVendorFiles as vendorFiles,
} from './native-launch.test-support.js'

vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  return { ...crypto, createHash: vi.fn(crypto.createHash) }
})

const PKG = 'node_modules/@openai/codex'
const LAYOUT = { layoutVersion: 1, entrypoint: 'bin/codex.exe' }

const folders: string[] = []
afterEach(async () => {
  invalidateCommandCache()
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })))
})

async function npmFolder(files: Record<string, string>) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'harness-codex-'))
  folders.push(folder)
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await writeFile(path.join(folder, name), content)
  }
  return folder
}

describe.runIf(process.platform === 'win32')('Codex npm launch on Windows', () => {
  const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
  const platformPackage = `node_modules/@openai/codex-win32-${process.arch}`
  it.each([
    ['nested', `${PKG}/${platformPackage}`],
    ['hoisted', platformPackage],
    ['bundled', PKG],
  ])('resolves a %s Codex npm binary with its launcher environment', async (_layout, prefix) => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      ...vendorFiles(prefix),
    })
    const launch = codexNpmLaunch({ PATH: folder, CODEX_MANAGED_BY_BUN: '1', EXTRA: 'kept' })
    expect(launch?.executable).toBe(path.join(folder, prefix, 'vendor', triple, 'bin', 'codex.exe'))
    expect(launch?.env).toMatchObject({
      EXTRA: 'kept',
      CODEX_MANAGED_BY_NPM: '1',
      // The npm launcher canonicalises with realpathSync, which keeps 8.3 short names on Windows.
      CODEX_MANAGED_PACKAGE_ROOT: realpathSync(path.join(folder, PKG)),
    })
    expect(launch?.env).not.toHaveProperty('CODEX_MANAGED_BY_BUN')
    expect(launch?.env['PATH']?.split(path.delimiter)[0]).toBe(folder)
  })

  it('keeps an edited Codex shim in charge of its own environment', async () => {
    const folder = await npmFolder({
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      'codex.cmd': NODE_SHIM.replace('GOTO start', 'SET CUSTOM_CONFIG=work\r\nGOTO start'),
      ...vendorFiles(PKG),
    })
    expect(codexNpmLaunch({ PATH: folder })).toBeUndefined()
  })

  it('leaves even a whitespace edit to the stock batch launcher in place', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM + ' ',
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      ...vendorFiles(PKG),
    })
    expect(codexNpmLaunch({ PATH: folder })?.executable).toBeUndefined()
  })

  it('keeps a Codex shim when its vendor executable is missing', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      ...vendorFiles(PKG, LAYOUT, false),
    })
    expect(codexNpmLaunch({ PATH: folder })).toBeUndefined()
  })

  it('starts the Codex that comes first on PATH, as a terminal would', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      ...vendorFiles(PKG),
      'standalone/codex.exe': 'MZ',
    })
    const dir = path.join(folder, 'standalone')

    expect(codexNpmLaunch({ Path: [folder, dir].join(path.delimiter) })?.executable).toBe(
      path.join(folder, PKG, 'vendor', triple, 'bin', 'codex.exe'),
    )
    // spawnCli starts the standalone executable it finds first itself.
    expect(codexNpmLaunch({ Path: [dir, folder].join(path.delimiter) })).toBeUndefined()
  })

  it('leaves a vendor layout it does not know to the launcher', async () => {
    for (const layout of [
      { ...LAYOUT, layoutVersion: 2 },
      { ...LAYOUT, entrypoint: 'bin/codex-next.exe' },
      undefined,
    ]) {
      const files = vendorFiles(PKG, layout ?? LAYOUT)
      if (!layout) delete files[`${PKG}/vendor/${triple}/codex-package.json`]
      const folder = await npmFolder({
        'codex.cmd': NODE_SHIM,
        [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
        ...files,
      })
      expect(codexNpmLaunch({ PATH: folder })).toBeUndefined()
    }
  })

  it('takes the platform package Node resolves for the launcher, as the launcher does', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      // An interrupted reinstall: the nested package lost its binary, and the
      // launcher stops there rather than starting a hoisted copy.
      ...vendorFiles(`${PKG}/${platformPackage}`, LAYOUT, false),
      ...vendorFiles(platformPackage),
    })
    expect(codexNpmLaunch({ PATH: folder })).toBeUndefined()
  })

  it('leaves an edited or missing JS launcher in charge even with a stock vendor layout', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      ...vendorFiles(PKG),
    })
    const resolve = () => codexNpmLaunch({ PATH: folder })?.executable
    const launcher = path.join(folder, PKG, 'bin', 'codex.js')
    expect(resolve()).toBeDefined()
    // A same-size edit that changes the environment of the child process.
    await writeFile(
      launcher,
      STOCK_CODEX_LAUNCHER.replace('CODEX_MANAGED_BY_NPM', 'CODEX_MANAGED_BY_XYZ'),
    )
    await utimes(launcher, 1_600_000_000, 1_600_000_000)
    expect.soft(resolve()).toBeUndefined()
    await rm(launcher)
    expect(resolve()).toBeUndefined()
  })

  it.each(['cmd', 'launcher', 'layout', 'platform manifest'] as const)(
    'defers an oversized %s file to the npm shim',
    async (kind) => {
      const prefix = `${PKG}/${platformPackage}`
      const folder = await npmFolder({
        'codex.cmd': NODE_SHIM,
        [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
        ...vendorFiles(prefix),
      })
      const names = {
        cmd: 'codex.cmd',
        launcher: `${PKG}/bin/codex.js`,
        layout: `${prefix}/vendor/${triple}/codex-package.json`,
        'platform manifest': `${prefix}/package.json`,
      } as const
      const name = names[kind]
      await appendFile(path.join(folder, name), ' '.repeat(2 * 1024 * 1024))
      // The adapter and the compiled proc package read the same fs built-ins.
      const wholeRead = vi.spyOn(fs, 'readFileSync')
      const boundedRead = vi.spyOn(fs, 'readSync')
      syncBuiltinESMExports()
      try {
        const executable = codexNpmLaunch({ PATH: folder })?.executable
        const unbounded = wholeRead.mock.calls.map(([file]) => String(file).toLowerCase())
        expect(unbounded).not.toContain(path.join(folder, name).toLowerCase())
        for (const { value } of boundedRead.mock.results)
          expect(value).toBeLessThanOrEqual(12 * 1024 + 1)
        expect(executable).toBeUndefined()
      } finally {
        wholeRead.mockRestore()
        boundedRead.mockRestore()
        syncBuiltinESMExports()
      }
    },
  )

  it('keys launcher verification by the selected executable size and mtime', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      ...vendorFiles(PKG),
    })
    const resolve = () => codexNpmLaunch({ PATH: folder })?.executable
    vi.mocked(createHash).mockClear()
    const exe = path.join(folder, PKG, 'vendor', triple, 'bin', 'codex.exe')
    expect(resolve()).toBe(exe)
    expect(resolve()).toBe(exe)
    expect(createHash).toHaveBeenCalledTimes(1)
    await utimes(exe, 1_600_000_000, 1_600_000_000)
    expect(resolve()).toBe(exe)
    expect(createHash).toHaveBeenCalledTimes(2)
    await writeFile(exe, 'MZ replacement')
    await utimes(exe, 1_600_000_000, 1_600_000_000)
    expect(resolve()).toBe(exe)
    expect(createHash).toHaveBeenCalledTimes(3)
    invalidateCommandCache()
    expect(resolve()).toBe(exe)
    expect(createHash).toHaveBeenCalledTimes(4)
  })

  it('leaves redirected platform manifests to the npm launcher', async () => {
    const prefix = `${PKG}/${platformPackage}`
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      ...vendorFiles(`${prefix}/alternate`),
      [`${prefix}/package.json`]: JSON.stringify({
        exports: { './package.json': './alternate/package.json' },
      }),
    })
    expect(codexNpmLaunch({ PATH: folder })?.executable).toBeUndefined()
  })

  it('uses the nearer platform package installed since the first launch', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: STOCK_CODEX_LAUNCHER,
      ...vendorFiles(platformPackage),
    })
    const resolve = () => codexNpmLaunch({ PATH: folder })?.executable
    const executable = (prefix: string) =>
      path.join(folder, prefix, 'vendor', triple, 'bin', 'codex.exe')
    expect(resolve()).toBe(executable(platformPackage))
    const nested = `${PKG}/${platformPackage}`
    for (const [file, contents] of Object.entries(vendorFiles(nested))) {
      const target = path.join(folder, file)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, contents)
    }
    invalidateCommandCache()
    expect(resolve()).toBe(executable(nested))
    // Removing only the selected executable leaves the shim in charge.
    await rm(executable(nested))
    expect(resolve()).toBeUndefined()
  })
})

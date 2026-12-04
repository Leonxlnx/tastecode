import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { invalidateCommandCache } from '@harness/proc'
import { afterEach, describe, expect, it } from 'vitest'
import { codexNpmLaunch } from './native-launch.js'
import {
  NPM_CODEX_SHIM as NODE_SHIM,
  codexVendorFiles as vendorFiles,
} from './native-launch.test-support.js'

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
      [`${PKG}/bin/codex.js`]: '',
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
      'codex.cmd': NODE_SHIM.replace('GOTO start', 'SET CUSTOM_CONFIG=work\r\nGOTO start'),
      ...vendorFiles(PKG),
    })
    expect(codexNpmLaunch({ PATH: folder })).toBeUndefined()
  })

  it('keeps a Codex shim when its vendor executable is missing', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: '',
      ...vendorFiles(PKG, LAYOUT, false),
    })
    expect(codexNpmLaunch({ PATH: folder })).toBeUndefined()
  })

  it('starts the Codex that comes first on PATH, as a terminal would', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: '',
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
        [`${PKG}/bin/codex.js`]: '',
        ...files,
      })
      expect(codexNpmLaunch({ PATH: folder })).toBeUndefined()
    }
  })

  it('takes the platform package Node resolves for the launcher, as the launcher does', async () => {
    const folder = await npmFolder({
      'codex.cmd': NODE_SHIM,
      [`${PKG}/bin/codex.js`]: '',
      // An interrupted reinstall: the nested package lost its binary, and the
      // launcher stops there rather than starting a hoisted copy.
      ...vendorFiles(`${PKG}/${platformPackage}`, LAYOUT, false),
      ...vendorFiles(platformPackage),
    })
    expect(codexNpmLaunch({ PATH: folder })).toBeUndefined()
  })
})

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureCli, spawnCli } from './cli.js'
import { appDataFolder, checkoutsFolder, dataFolder } from './data-folder.js'
import { spawnOwned } from './kill.js'
import { HIDDEN_CONSOLE, OWN_VARIABLES, withoutOwnVariables } from './own-environment.js'
import { StdioJsonRpc } from './jsonrpc.js'

const root = fileURLToPath(new URL('../../../', import.meta.url))
/** A stand-in for an agent, a script or a server: prints what it was started with. */
const PRINT = ['-e', 'process.stdout.write(JSON.stringify(process.env))']

/** As the desktop shell starts its server. */
const REAL = path.join(os.tmpdir(), 'the-users-real-data')
beforeEach(() => {
  for (const name of OWN_VARIABLES) vi.stubEnv(name, `${name} of the app`)
  vi.stubEnv('HARNESS_DATA_DIR', REAL)
  vi.stubEnv('HARNESS_PORT', '4311')
  vi.stubEnv('PWD', REAL)
  vi.stubEnv('PROJECT_SETTING', 'kept')
})
afterEach(() => vi.unstubAllEnvs())

async function printed(child: ReturnType<typeof spawnCli>): Promise<NodeJS.ProcessEnv> {
  return JSON.parse((await captureCli(child)).stdout)
}

/** The names a child has although only this process should. */
const own = (env: NodeJS.ProcessEnv) =>
  Object.keys(env).filter((name) => [...OWN_VARIABLES, 'PWD'].includes(name.toUpperCase()))

describe('what a program started by the app is told about the app', () => {
  it('reaches a child that is started the plain way, as these tests set it up', async () => {
    const env = await printed(spawn(process.execPath, PRINT, { stdio: 'pipe', windowsHide: true }))
    expect(env['HARNESS_DATA_DIR']).toBe(REAL)
    expect(own(env)).toHaveLength(OWN_VARIABLES.length + 1)
  })

  it.each([
    ['spawnCli', () => spawnCli(process.execPath, PRINT)],
    ['spawnCli with variables', () => spawnCli(process.execPath, PRINT, { env: { A: '1' } })],
    [
      'spawnCli with a copy of the whole environment',
      () => spawnCli(process.execPath, PRINT, { env: { ...process.env }, replaceEnv: true }),
    ],
    ['spawnOwned', () => spawnOwned(process.execPath, PRINT)],
    [
      'spawnOwned with a copy of the whole environment',
      () => spawnOwned(process.execPath, PRINT, { env: { ...process.env, A: '1' } }),
    ],
  ])('is nothing through %s', async (_name, start) => {
    const env = await printed(start())
    expect(own(env)).toEqual([])
    expect(env['PROJECT_SETTING']).toBe('kept')
  })

  it('is nothing for an app-server that speaks JSON-RPC', async () => {
    const rpc = new StdioJsonRpc(
      spawnCli(process.execPath, [
        '-e',
        `process.stdin.once('data', (line) => console.log(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(line).id, result: process.env })))`,
      ]),
      'stand-in',
    )
    const env = (await rpc.request('environment', {})) as NodeJS.ProcessEnv
    await rpc.dispose()
    expect(own(env)).toEqual([])
    expect(env['PROJECT_SETTING']).toBe('kept')
  })

  it('is what a caller hands over on purpose', async () => {
    const env = await printed(
      spawnCli(process.execPath, PRINT, {
        env: {
          HARNESS_WORKSPACE_PATH: root,
          HARNESS_MCP_TOKEN_1: 'a token',
          // An agent whose own environment in Settings names another data folder.
          HARNESS_DATA_DIR: path.join(os.tmpdir(), 'another'),
        },
      }),
    )
    expect(env['HARNESS_WORKSPACE_PATH']).toBe(root)
    expect(env['HARNESS_MCP_TOKEN_1']).toBe('a token')
    expect(env['HARNESS_DATA_DIR']).toBe(path.join(os.tmpdir(), 'another'))
    expect(env['HARNESS_PORT']).toBeUndefined()
  })

  it('is everything for a part of the app itself', async () => {
    const env = await printed(spawnOwned(process.execPath, PRINT, { ownProgram: true }))
    expect(env['HARNESS_DATA_DIR']).toBe(REAL)
    expect(env['HARNESS_PORT']).toBe('4311')
  })

  it('says on Windows that its console windows are not the person’s', async () => {
    const mark = process.platform === 'win32' ? '1' : undefined
    // An agent of another copy started this one: what the person opens here is theirs again.
    vi.stubEnv(HIDDEN_CONSOLE, '1')
    expect(withoutOwnVariables()[HIDDEN_CONSOLE]).toBeUndefined()
    expect((await printed(spawnCli(process.execPath, PRINT)))[HIDDEN_CONSOLE]).toBe(mark)
    const env = { [HIDDEN_CONSOLE]: '0' }
    expect((await printed(spawnCli(process.execPath, PRINT, { env })))[HIDDEN_CONSOLE]).toBe('0')
  })

  it('leaves this process its own', () => {
    withoutOwnVariables()
    expect(dataFolder()).toBe(REAL)
  })

  it('leaves another product its HARNESS_ variables', () => {
    const env = { HARNESS_PLATFORM_API_KEY: 'theirs', HARNESS_ACCOUNT_ID: 'theirs' }
    expect(withoutOwnVariables(env, env)).toEqual(env)
  })

  it.runIf(process.platform === 'win32')('finds a name in any case on Windows', () => {
    expect(withoutOwnVariables({ Harness_Data_Dir: REAL, Path: 'C:\\tools' })).toEqual({
      Path: 'C:\\tools',
    })
  })

  it('names every variable the app reads about itself', () => {
    const handedOver = ['HARNESS_WORKSPACE_PATH', 'HARNESS_MCP_TOKEN_']
    const folders = ['apps/server/src', 'apps/desktop/src'].concat(
      readdirSync(path.join(root, 'packages')).map((name) => `packages/${name}/src`),
    )
    // As it is read (`env['X']`, `env.X`) or set (`X: value`), not a constant of that name.
    const named =
      /(?:env\.|['"`]|(?<=[{\s])(?=\w+:))((?:HARNESS|SYNTAX_HOST|TASTECODE_FEEDBACK)_[A-Z_]+)/g
    const read = new Set<string>()
    for (const folder of folders.map((name) => path.join(root, name)).filter(existsSync))
      for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
        if (!file.endsWith('.ts') || /\.(?:test|bench|profile)\.ts$/.test(file)) continue
        const text = readFileSync(path.join(folder, file), 'utf8')
        for (const [, name] of text.matchAll(named)) read.add(name!)
      }
    expect(read.size).toBeGreaterThan(20)
    expect([...read].filter((name) => ![...OWN_VARIABLES, ...handedOver].includes(name))).toEqual(
      [],
    )
  }, 60_000)
})

describe('the tests of this repository', () => {
  it('never open the real data folder, whoever starts them', () => {
    vi.unstubAllEnvs()
    const temporary = path.join(os.tmpdir(), 'syntax-tests-')
    expect(dataFolder().startsWith(temporary)).toBe(true)
    expect(checkoutsFolder().startsWith(temporary)).toBe(true)
    expect(process.env['HARNESS_CONFIG_DIR']?.startsWith(temporary)).toBe(true)
    expect(dataFolder()).not.toContain(appDataFolder())
    expect(process.env['HARNESS_PORT']).toBeUndefined()
  })

  it('are set up like that in every package that can reach the app', () => {
    const packages = ['apps', 'packages'].flatMap((folder) =>
      readdirSync(path.join(root, folder)).map((name) => path.join(root, folder, name)),
    )
    const without = packages.filter((folder) => {
      const manifest = path.join(folder, 'package.json')
      if (!existsSync(manifest)) return false
      const text = readFileSync(manifest, 'utf8')
      if (!/"test": "vitest/.test(text) || !text.includes('"@harness/proc"')) return false
      const config = path.join(folder, 'vitest.config.ts')
      return !existsSync(config) || !readFileSync(config, 'utf8').includes('tools/vitest/config.ts')
    })
    expect(without).toEqual([])
  })
})

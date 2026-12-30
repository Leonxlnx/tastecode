import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { runStandalone } from './headless-host.js'

let root = ''
/** What the host would say, from a stand-in that is started exactly as the host is. */
const HOST = `
const { HARNESS_DATA_DIR, SYNTAX_HOST_HOME, SYNTAX_HOST_INTERACTIVE } = process.env
process.send(JSON.stringify({ HARNESS_DATA_DIR, SYNTAX_HOST_HOME, SYNTAX_HOST_INTERACTIVE }))
`
vi.mock('@harness/proc/kill', async (actual) => {
  const real = await actual<typeof import('@harness/proc/kill')>()
  return {
    ...real,
    spawnOwned: (
      command: string,
      _args: readonly string[],
      options: Parameters<typeof real.spawnOwned>[2] & object,
    ) => real.spawnOwned(command, [path.join(root, 'host.cjs')], options),
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

it('starts the host in the background with the folders this one was given', async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'syntax-host-background-'))
  writeFileSync(path.join(root, 'host.cjs'), HOST)
  vi.stubEnv('SYNTAX_HOST_HOME', path.join(root, 'profile'))
  vi.stubEnv('HARNESS_DATA_DIR', path.join(root, 'data'))
  const written: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => written.push(String(text)) > 0)
  await runStandalone('start', ['--allow-control', '--background'])
  expect(written.map((text) => JSON.parse(text))).toEqual([
    {
      SYNTAX_HOST_HOME: path.join(root, 'profile'),
      HARNESS_DATA_DIR: path.join(root, 'data'),
      SYNTAX_HOST_INTERACTIVE: expect.stringMatching(/^[01]$/),
    },
  ])
}, 60_000)

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, expect, it, vi } from 'vitest'
import { methods } from '@harness/contracts'
import { GitHubSettings } from './github-settings.js'

const { run, spawn, kill } = vi.hoisted(() => ({ run: vi.fn(), spawn: vi.fn(), kill: vi.fn() }))
vi.mock('@harness/proc/cli', () => ({
  runCli: run,
  spawnCli: spawn,
  isInstalled: async () => true,
}))
vi.mock('@harness/proc/kill', () => ({ killTree: kill }))
beforeEach(() => vi.resetAllMocks())

function fake() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  })
  spawn.mockReturnValue(child)
  return child
}

it('limits device code access to the initiating socket and discards late output', () => {
  const child = fake()
  const changed = vi.fn()
  const github = new GitHubSettings(changed)
  const owner = {}
  expect(github.start(owner)).toEqual({ step: 'starting' })
  child.stderr.write('one-time co')
  child.stdout.write('de: DEMO-1234\nprivate diagnostic')
  expect(github.progress(owner)).toEqual({ step: 'code', code: 'DEMO-1234' })
  expect(github.progress({})).toEqual({ step: 'idle' })
  github.cancel(owner)
  expect(kill).toHaveBeenCalledWith(child)
  child.emit('close', 0)
  expect(changed).not.toHaveBeenCalled()
  expect(github.progress(owner)).toEqual({ step: 'idle' })
})

it('announces completion without retaining a device code or CLI diagnostics', () => {
  const child = fake()
  const changed = vi.fn()
  const github = new GitHubSettings(changed)
  const owner = {}
  github.start(owner)
  child.stderr.write('one-time code: DEMO-1234')
  child.emit('close', 0)
  expect(github.progress(owner)).toEqual({ step: 'done' })
  expect(changed).toHaveBeenCalledTimes(1)
  const failed = fake()
  github.start(owner)
  failed.stderr.write('private diagnostic')
  failed.emit('close', 1)
  expect(github.progress(owner)).toEqual({ step: 'failed' })
})

it('switches and signs out only a listed account with fixed CLI arguments', async () => {
  const github = new GitHubSettings(vi.fn())
  run.mockResolvedValue({
    code: 0,
    stdout: JSON.stringify({
      hosts: {
        'github.com': [{ login: 'demo', active: true, state: 'success', token: 'PRIVATE-FIXTURE' }],
      },
    }),
  })
  expect(await github.accounts()).toEqual({
    available: true,
    accounts: [{ login: 'demo', active: true, ok: true }],
  })
  await expect(github.change('logout', 'other')).rejects.toThrow()
  for (const action of ['switch', 'logout'] as const) {
    await github.change(action, 'demo')
    expect(run).toHaveBeenLastCalledWith(
      'gh',
      ['auth', action, '--hostname', 'github.com', '--user', 'demo'],
      15000,
      expect.anything(),
    )
  }
  expect(methods['github.switch'].params.safeParse({ login: '--invalid' }).success).toBe(false)
  expect(methods['github.login'].params.safeParse({ command: 'other' }).success).toBe(false)
})

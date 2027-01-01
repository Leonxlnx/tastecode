import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { FleetStateSchema, type FleetRecipe, type FleetPlan } from '@harness/contracts'
import { FleetService, type FleetOptions } from './fleet.js'
import { runDeviceCheck } from './device-execute-check.js'

let home: string, source: string, destination: string, base: string
let services: FleetService[]
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
beforeEach(() => {
  services = []
  home = mkdtempSync(path.join(os.tmpdir(), 'syntax-pair-'))
  source = path.join(home, 'controller')
  destination = path.join(home, 'worker')
  git(home, 'init', '--quiet', source)
  writeFileSync(path.join(source, 'note.txt'), 'base')
  git(source, 'add', '.')
  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base')
  base = git(source, 'rev-parse', 'HEAD')
  git(home, 'clone', '-q', source, destination)
})
afterEach(async () => {
  await Promise.all(services.map((service) => service.close()))
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})
function endpoint(
  root: string,
  execute: FleetOptions['execute'],
  options: Partial<FleetOptions> = {},
) {
  let key: string | undefined
  return async () => {
    const service = new FleetService({
      controlPort: () => 4311,
      file: root + '.sqlite',
      projects: () => [{ path: root, name: 'Project' }],
      keys: {
        get: () => key,
        set: (v) => {
          key = v
        },
      },
      name: path.basename(root),
      changed: () => {},
      execute,
      ...options,
    })
    services.push(service)
    await service.start()
    return service
  }
}
const check: FleetRecipe = {
  kind: 'check',
  executable: process.execPath,
  args: ['-e', "console.log(require('node:fs').readFileSync('note.txt','utf8'))"],
}
const realCheck: FleetOptions['execute'] = (options) => {
  if (options.recipe.kind !== 'check') throw new Error('Expected check')
  return runDeviceCheck({ ...options, recipe: options.recipe })
}
async function pair(
  execute: FleetOptions['execute'],
  autoApprove = false,
  recipe = check as FleetRecipe,
) {
  const controller = endpoint(source, realCheck)
  const host = await endpoint(destination, execute)()
  const client = await controller()
  await host.act({ op: 'listen', address: '127.0.0.1', port: 0 })
  const { code } = await host.act({ op: 'invite' })
  const paired = await client.act({ op: 'pair', code: code! })
  const peer = paired.state.peers[0]!
  expect(peer.targets).toHaveLength(0)
  const peerId = host.status().peers[0]!.id
  await host.act({
    op: 'share',
    share: { name: 'Check', peerId, projectPath: destination, autoApprove, recipe, minutes: 1 },
  })
  const { state } = await client.act({ op: 'refresh' })
  const target = state.peers[0]!.targets[0]!
  const step = { peerId: peer.id, targetId: target.id, version: target.version }
  const plan: FleetPlan = { name: 'Try', projectPath: source, steps: [step] }
  const action = { op: 'start' as const, plan, files: [] as string[], requestId: 'first', base }
  return { client, host, action, controller, step }
}
const wait = async (test: () => boolean) =>
  vi.waitFor(() => expect(test()).toBe(true), { timeout: 10000, interval: 75 })
it('sends only selected edits, requires approval and returns evidence without touching either checkout', async () => {
  const execute = vi.fn(realCheck)
  const { client, host, action } = await pair(execute)
  writeFileSync(path.join(source, 'note.txt'), 'chosen')
  writeFileSync(path.join(source, 'private.txt'), 'local only')
  writeFileSync(path.join(destination, 'note.txt'), 'unrelated')
  action.files = ['note.txt']
  const start = await client.act(action)
  expect((await client.act(action)).runId).toBe(start.runId)
  await expect(client.act({ ...action, files: [] })).rejects.toThrow('different inputs')
  await wait(() => host.status().jobs[0]?.state === 'approval')
  const incoming = host.status().jobs[0]!
  expect(incoming.files).toEqual(['note.txt'])
  expect(execute).not.toHaveBeenCalled()
  writeFileSync(path.join(source, 'note.txt'), 'later')
  const decision = { op: 'decide' as const, id: incoming.id, allow: true }
  await host.act(decision)
  await expect(host.act(decision)).rejects.toThrow()
  await wait(() => client.status().jobs[0]?.stale === true)
  const done = FleetStateSchema.parse(client.status()).jobs[0]!
  expect(done).toMatchObject({ state: 'passed', exitCode: 0, stale: true })
  expect(done.output.trim()).toBe('chosen')
  expect(execute).toHaveBeenCalledTimes(1)
  expect(existsSync(execute.mock.calls[0]![0].cwd)).toBe(false)
  expect(readFileSync(path.join(source, 'note.txt'), 'utf8')).toBe('later')
  expect(readFileSync(path.join(destination, 'note.txt'), 'utf8')).toBe('unrelated')
})
it('reconnects the original run after restarting the sender and deduplicates a repeated request', async () => {
  const execute = vi.fn(realCheck)
  const { client, host, action, controller } = await pair(execute)
  const start = await client.act(action)
  await wait(() => host.status().jobs[0]?.state === 'approval')
  await client.close()
  services = services.filter((s) => s !== client)
  await host.act({ op: 'decide', id: host.status().jobs[0]!.id, allow: true })
  const again = await controller()
  await wait(() => again.status().jobs[0]?.state === 'passed')
  expect((await again.act(action)).runId).toBe(start.runId)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(host.status().jobs.length).toBe(1)
})
it('does not send an agent proposal without local approval and stops an accepted child', async () => {
  const { client, host, step } = await pair(
    async ({ signal }) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    true,
  )
  const runId = await client.propose('chat', source, step.targetId, '', [])
  expect(client.status().jobs[0]).toMatchObject({ state: 'approval', threadId: 'chat' })
  expect(host.status().jobs).toEqual([])
  await client.act({ op: 'decide', id: client.status().jobs[0]!.id, allow: true })
  await wait(() => host.status().jobs[0]?.state === 'running')
  await client.act({ op: 'stop', runId })
  await wait(() => client.status().jobs[0]?.state === 'cancelled')
  expect(host.status().jobs[0]?.state).toBe('cancelled')
})
it('runs a parallel group before an agent and returns a downloadable patch, never applies it', async () => {
  const execute = vi.fn<FleetOptions['execute']>(async ({ cwd, prompt }) => {
    if (prompt.startsWith('combine')) {
      expect(prompt).toContain('result b')
      expect(prompt).toContain('result a')
      writeFileSync(path.join(cwd, 'note.txt'), 'combined')
    }
    return { output: 'result ' + prompt, exitCode: 0 }
  })
  const { client, action, step } = await pair(execute, true, { kind: 'agent', provider: 'codex' })
  action.plan.steps = [
    { ...step, prompt: 'a' },
    { ...step, prompt: 'b', parallel: true },
    { ...step, prompt: 'combine', ask: true },
  ]
  await client.act(action)
  await wait(() => client.status().jobs[2]?.state === 'approval')
  expect(execute).toHaveBeenCalledTimes(2)
  const id = client.status().jobs[2]!.id
  await client.act({ op: 'decide', id, allow: true })
  await wait(() => client.status().jobs[2]?.state === 'passed')
  const saved = await client.act({ op: 'saveRun', runId: client.status().jobs[2]!.runId })
  expect(saved.state.workflows[0]!.steps).toMatchObject(action.plan.steps)
  expect(saved.state.workflows[0]!.steps[2]!.prompt).toBe('combine')
  const result = await client.act({ op: 'patch', id })
  expect(Buffer.from(result.patch!, 'base64').toString()).toContain('+combined')
  expect(readFileSync(path.join(source, 'note.txt'), 'utf8')).toBe('base')
  expect(readFileSync(path.join(destination, 'note.txt'), 'utf8')).toBe('base')
})
it('runs a daily workflow at most once that day and blocks further steps after failure', async () => {
  const execute = vi.fn<FleetOptions['execute']>(async () => ({ exitCode: 1, output: 'failed' }))
  const { client, action, step } = await pair(execute, true)
  const now = new Date(2026, 1, 1, 12, 3)
  action.plan.steps = [step, step]
  await client.act({ op: 'save', plan: action.plan, daily: '12:03' })
  await client.checkSchedules(now)
  await client.checkSchedules(now)
  await wait(() => client.status().jobs[1]?.state === 'cancelled')
  expect(client.status().jobs).toHaveLength(2)
  expect(client.status().jobs[0]?.state).toBe('failed')
  expect(execute).toHaveBeenCalledTimes(1)
})

it('runs on this computer with hosting off and keeps the daily history across edits', async () => {
  const execute = vi.fn(realCheck)
  const client = await endpoint(source, execute)()
  const share = {
    name: 'Local check',
    peerId: 'local',
    projectPath: source,
    autoApprove: true,
    recipe: check,
    minutes: 1,
  }
  const { state } = await client.act({ op: 'share', share })
  expect(state.enabled).toBe(false)
  const target = state.peers[0]!.targets[0]!
  const plan = {
    name: 'Local',
    projectPath: source,
    steps: [{ peerId: 'local', targetId: target.id, version: target.version }],
  }
  const saved = await client.act({ op: 'save', plan, daily: '10:09' })
  const id = saved.state.workflows[0]!.id
  const now = new Date(2026, 1, 1, 10, 9)
  await client.checkSchedules(now)
  await wait(() => client.status().jobs[0]?.state === 'passed')
  const updated = await client.act({
    op: 'save',
    id,
    plan: { ...plan, name: 'Local renamed' },
    daily: '10:09',
  })
  expect(updated.state.workflows).toHaveLength(1)
  expect(updated.state.workflows[0]).toMatchObject({
    id,
    lastDate: '2026-02-01',
    name: 'Local renamed',
  })
  await client.checkSchedules(now)
  expect(execute).toHaveBeenCalledTimes(1)
  await client.act({ op: 'remove', id })
  await expect(client.act({ op: 'save', id, plan })).rejects.toThrow('removed')
})
it('withdraws a pending job when the host removes its permission', async () => {
  const execute = vi.fn(realCheck)
  const { action, client, host, step } = await pair(execute)
  await client.act(action)
  await wait(() => host.status().jobs[0]?.state === 'approval')
  const id = host.status().jobs[0]!.id
  await host.act({ op: 'unshare', id: step.targetId })
  await expect(host.act({ op: 'decide', id, allow: true })).rejects.toThrow()
  expect(host.status().jobs[0]?.state).toBe('cancelled')
  expect(execute).not.toHaveBeenCalled()
  await client.act({ op: 'refresh' })
  expect(client.status().peers[0]?.targets).toEqual([])
})

it('hosts wherever it is reached, and says where', async () => {
  const at = ['127.0.0.1', '::1']
  const host = await endpoint(destination, realCheck, { addresses: () => at })()
  expect(host.status()).toMatchObject({ enabled: false })
  const { state } = await host.act({ op: 'listen', address: '127.0.0.1', port: 0, auto: true })
  expect(state).toMatchObject({ enabled: true, auto: true, addresses: at })
  const client = await endpoint(source, realCheck)()
  const { code } = await host.act({ op: 'invite' })
  const paired = await client.act({ op: 'pair', code: code! })
  expect(paired.state.peers[0]).toMatchObject({ online: true })
  const off = await host.act({ op: 'disable' })
  expect(off.state.enabled).toBe(false)
  expect(off.state.auto).toBeUndefined()
})
it('accepts a webhook delivery once across restarts and revokes the address on edit', async () => {
  const execute = vi.fn(realCheck)
  const controller = endpoint(source, execute)
  const first = await controller()
  const share = {
    name: 'Local check',
    peerId: 'local',
    projectPath: source,
    autoApprove: true,
    recipe: check,
    minutes: 1,
  }
  const { state } = await first.act({ op: 'share', share })
  const target = state.peers[0]!.targets[0]!
  const plan = {
    name: 'Hook',
    projectPath: source,
    steps: [{ peerId: 'local', targetId: target.id, version: target.version }],
  }
  const saved = await first.act({ op: 'save', plan })
  const id = saved.state.workflows[0]!.id
  const enabled = await first.act({ op: 'webhook', id, enabled: true })
  const secret = new URL(enabled.url!).pathname.split('/').at(-1)!
  expect(JSON.stringify(enabled.state)).not.toContain(secret)
  expect(first.webhook(id, 'bad', 'event')).toBe('unknown')
  expect(first.webhook(id, secret, '')).toBe('refused')
  expect(first.webhook(id, secret, 'event')).toBe('started')
  expect(first.webhook(id, secret, 'another')).toBe('running')
  await wait(() => first.status().jobs[0]?.state === 'passed')
  await first.close()
  services = services.filter((s) => s !== first)
  const second = await controller()
  expect(second.webhook(id, secret, 'event')).toBe('started')
  expect(second.status().jobs).toHaveLength(1)
  const next = await second.act({ op: 'webhook', id, enabled: true })
  const rotated = new URL(next.url!).pathname.split('/').at(-1)!
  expect(second.webhook(id, secret, 'other')).toBe('unknown')
  await second.act({ op: 'save', id, plan })
  expect(second.webhook(id, rotated, 'other')).toBe('unknown')
  expect(execute).toHaveBeenCalledTimes(1)
})

it('keeps damaged device storage intact and disables the worker', () => {
  const file = path.join(home, 'broken.sqlite')
  writeFileSync(file, 'broken data')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    expect(
      FleetService.open({
        file,
        keys: { get: () => undefined, set: () => {} },
        projects: () => [],
        execute: realCheck,
        changed: () => {},
      }),
    ).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Hosting and workflows are disabled'))
    expect(readFileSync(file, 'utf8')).toBe('broken data')
  } finally {
    warn.mockRestore()
  }
})

it('runs the CLI project’s latest commit without a checkout on the desktop', async () => {
  const execute = vi.fn(realCheck)
  const worker = endpoint(destination, execute, { workerOnly: true, headless: { providers: [] } })
  const host = await worker()
  const desktop = await endpoint(source, realCheck, { projects: () => [] })()
  await host.act({ op: 'listen', address: '127.0.0.1', port: 0 })
  const { code } = await host.act({ op: 'invite' })
  const paired = await desktop.act({ op: 'pair', code: code! })
  const peer = paired.state.peers[0]!
  expect(peer.host?.projects[0]?.name).toBe('Project')
  expect(JSON.stringify(peer.host)).not.toContain(destination)
  const projectId = peer.host!.projects[0]!.id
  const configure = {
    op: 'configure' as const,
    peerId: peer.id,
    projectId,
    name: 'From host',
    recipe: check,
    minutes: 1,
  }
  await expect(desktop.act({ ...configure, projectId: 'not-offered' })).rejects.toThrow('project')
  await expect(
    desktop.act({ ...configure, recipe: { kind: 'agent', provider: 'codex' } }),
  ).rejects.toThrow('installed agent')
  await desktop.act(configure)
  const added = await desktop.act(configure)
  const targets = added.state.peers[0]!.targets
  expect(targets).toHaveLength(1)
  const { id: targetId, version } = targets[0]!
  const target = { targetId, version, peerId: peer.id }
  const start = { op: 'startHost' as const, ...target, requestId: 'host-request' }
  await expect(desktop.act({ ...start, version: 'old' })).rejects.toThrow('current action')
  writeFileSync(path.join(destination, 'note.txt'), 'host edits')
  const once = await desktop.act(start)
  expect((await desktop.act(start)).runId).toBe(once.runId)
  await wait(() => desktop.status().jobs[0]?.state === 'passed')
  const done = desktop.status().jobs[0]!
  expect(done.hostProjectId).toBe(projectId)
  expect(done.output.trim()).toBe('base')
  expect(readFileSync(path.join(destination, 'note.txt'), 'utf8')).toBe('host edits')
  expect(execute).toHaveBeenCalledTimes(1)
  await host.close()
  services = services.filter((service) => service !== host)
  await worker()
  const refreshed = await desktop.act({ op: 'refresh' })
  expect(refreshed.state.peers[0]!.targets).toEqual(targets)
  await desktop.act({ op: 'unconfigure', ...target })
  await expect(desktop.act({ ...start, requestId: 'new' })).rejects.toThrow('unavailable')
})

it('rejects remote setup on a normal desktop even for a paired sender', async () => {
  const host = await endpoint(destination, realCheck)()
  const { createDeviceLink } = await import('./device-link.js')
  const link = createDeviceLink({
    label: 'Controller',
    read: () => undefined,
    write() {},
    keys: { get: () => undefined, set() {} },
    onChange() {},
    onRequest: async () => undefined,
  })
  try {
    await host.act({ op: 'listen', address: '127.0.0.1', port: 0 })
    const { code } = await host.act({ op: 'invite' })
    await link.pair(code!)
    const id = link.status().peers[0]!.id
    await expect(
      link.request(id, {
        op: 'configure',
        projectId: 'any',
        name: 'Tests',
        recipe: check,
        minutes: 1,
      }),
    ).rejects.toThrow('does not allow remote setup')
    expect(host.status().shares).toHaveLength(0)
  } finally {
    await link.close()
  }
})

it('calls this computer as the phone page does, not by its network name', () => {
  const hostname = vi.spyOn(os, 'hostname').mockReturnValue('Garden-MacBook-Pro.local')
  try {
    const service = new FleetService({
      controlPort: () => 4311,
      file: source + '.sqlite',
      projects: () => [],
      keys: { get: () => undefined, set: () => {} },
      changed: () => {},
      execute: realCheck,
    })
    services.push(service)
    expect(service.status().name).toBe('Garden MacBook Pro')
  } finally {
    hostname.mockRestore()
  }
})

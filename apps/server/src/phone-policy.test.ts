import { state } from './server-connection.test-support.js'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { methods } from '@harness/contracts'
import * as agentSettings from './agent-settings.js'
import * as git from './workspace-git.js'
import * as review from './diff-review.js'
import { CheckoutPullRequests } from './checkout-pull-request.js'
import { PullRequestService } from './pull-requests.js'
import { Orchestrator } from './orchestrator.js'
import { startServer } from './server.js'
import { phoneLink, send } from './phone-client.test-support.js'
import { PhoneLinkSocket } from './phone-access.js'
import { PHONE_METHODS, PHONE_CHANNELS, agentMethods, personMethods } from './phone-policy.js'

type Frame = { id?: string; error?: { code: string; message: string }; result?: unknown }
const sockets: WebSocket[] = []
let server: ReturnType<typeof startServer> | undefined
let serial = 0

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate()
  await server?.close()
  server = undefined
  state.servers.length = state.projects.length = state.handled.length = 0
  state.threads.clear()
  state.credentials.clear()
  state.phoneAccessState = undefined
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function client(kind = 'local') {
  vi.stubEnv('HARNESS_PHONE_HOST', '127.0.0.1')
  vi.stubEnv('HARNESS_PHONE_PORT', '0')
  vi.stubEnv('HARNESS_PHONE_ACCESS', '1')
  const accessToken = kind === 'headless' ? 'test' : undefined
  const instanceToken = kind === 'window' ? 'test' : undefined
  server = startServer({ port: 0, accessToken, instanceToken })
  const listener = state.servers.at(-1)!
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw Error('No test port')
  const url = 'ws://127.0.0.1:' + address.port + (accessToken ? '/?token=test' : '')
  const socket = new WebSocket(url, instanceToken ? ['tastecode', 'tastecode.test'] : [], {
    origin: instanceToken
      ? 'file://'
      : accessToken
        ? 'https://remote.example'
        : kind === 'browser'
          ? 'http://127.0.0.1:5184'
          : undefined,
  })
  sockets.push(socket)
  const replies: Frame[] = []
  socket.on('message', (data) => replies.push(JSON.parse(String(data))))
  await once(socket, 'message')
  return async (method: string, params: unknown) => {
    const id = String(++serial)
    socket.send(JSON.stringify({ id, method, params }))
    return reply(replies, id)
  }
}

async function reply(frames: Frame[], id: string) {
  return vi.waitUntil(() => frames.find((f) => f.id === id), { interval: 2, timeout: 5000 })
}

async function paired() {
  const listen = vi.spyOn(PhoneLinkSocket.prototype, 'onMessage')
  const host = await client()
  const { status, pairing } = (await host('phone.startPairing', {})).result as {
    status: { port: number }
    pairing: { uri: string }
  }
  const { key, secret } = JSON.parse(
    Buffer.from(new URL(pairing.uri).searchParams.get('p')!, 'base64url').toString(),
  )
  const phone = await phoneLink(status.port, key, { v: 1, name: 'Tests', pair: secret })
  sockets.push(phone.socket)
  await vi.waitUntil(() => phone.frames.length)
  const link = listen.mock.contexts[0]!
  async function ask(method: string, params: unknown, id = String(++serial)) {
    const offset = phone.frames.length
    send(phone, { id, method, params })
    return vi.waitUntil(
      () => phone.frames.slice(offset).find((f) => f['id'] === id) as Frame | undefined,
      { interval: 2, timeout: 5000 },
    )
  }
  return { host, phone, ask, link }
}

// Deliberate inventory. Changes require reviewing the new operation or channel.
const allowed = `
accounts.create accounts.detect accounts.list accounts.pool accounts.remove accounts.rename
accounts.setActive acp.agents agentNotes.settings agentNotes.updateSettings alerts.local
alerts.register alerts.status alerts.unregister attachments.read attachments.saveImage
auth.cancelLogin auth.signOut auth.startLogin auth.status auth.useApiKey
backgroundModel.generateCommitMessage backgroundModel.generateTitle backgroundModel.settings
backgroundModel.updateSettings backgroundTasks.list backgroundTasks.stop commands.list
composer.defaults composer.setDefaults github.accounts github.cancel github.login github.logout
github.progress github.switch mcp.add mcp.cancelOAuth mcp.list mcp.reconnect mcp.reload
mcp.remove mcp.removeInherited mcp.signOut mcp.startOAuth mcp.update models.hidden models.list
models.setHidden phone.leave preferences.get preferences.update profile.stats projects.add
projects.browse projects.createChatFolder projects.list projects.pin projects.remove
projects.rename providers.accountContextSettings providers.accountRuntimeSettings
providers.contextSettings providers.install providers.launch providers.list providers.roster
providers.runtimeSettings providers.setRoster providers.update
providers.updateAccountContextSettings providers.updateAccountRuntimeSetting
providers.updateContextSettings providers.updateRuntimeSettings providers.updates
pullRequests.action pullRequests.checkout pullRequests.create pullRequests.detail pullRequests.files
pullRequests.forCheckout pullRequests.image pullRequests.list pullRequests.metadataOptions
runGroups.keep runGroups.list runGroups.removeCheckout runGroups.start runGroups.status
runGroups.stop savedPrompts.list savedPrompts.remove savedPrompts.save schedules.continueRun
schedules.endRun schedules.list schedules.remove schedules.runNow schedules.save
schedules.setPaused search.sessions sideChat.close sideChat.start sidebar.settings
sidebar.updateSettings skills.installFromFolder skills.list skills.setEnabled
subagents.settings subagents.updateSettings system.info system.panicStop terminal.close
terminal.input terminal.list terminal.open terminal.resize terminal.run terminal.scripts
terminal.status terminal.unwatch terminal.watch thread.changeProvider thread.changedSince
thread.changesSince thread.checkTurn thread.checkpoints thread.delete thread.deleteQueuedTurn
thread.diff thread.discardWorktree thread.history thread.interrupt thread.item
thread.markChanges thread.moveQueuedTurn thread.pin thread.putBackTurnChanges thread.queue
thread.rename thread.respondToApproval thread.respondToUserInput thread.restore
thread.reviewFile thread.reviewHunk thread.seenChanges thread.sendTurn thread.setApproval
thread.setKeepActive thread.setSettings thread.setUntil thread.settings thread.settle thread.snooze
thread.start thread.steerQueuedTurn thread.stopCheck thread.stopSubagent thread.stopUntil
thread.subagentTranscript
thread.subagents thread.turnDiff thread.undoRestore thread.undoReview thread.undoTurnChanges
thread.unsavedWork thread.unsettle thread.unsnooze thread.until usage.history
usage.resetHistory usage.summary workspace.branches workspace.commit workspace.commitFiles
workspace.createBranch workspace.diff workspace.info workspace.push workspace.stopWrites
workspace.switchBranch
workspace.undoCommit
`
  .trim()
  .split(/\s+/)
const channels = `
accounts.changed agentNotes.settings agentSettings.changed backgroundTasks.changed
commands.changed composer.defaults github.changed mcp.changed models.changed models.hidden
preferences.changed projects.changed providerHistory.changed providers.roster
savedPrompts.changed schedules.changed server.welcome sideChat.event sidebar.settings
skills.changed subagent.event subagents.settings terminal.exit terminal.output terminal.size
thread.event thread.lifecycle thread.queue thread.settings
thread.untilChanged
`
  .trim()
  .split(/\s+/)
const denied = `
app.result attachments.saveVoice browser.result chatImport.scan chatImport.start
chatImport.stop client.capabilities computerUse.setEnabled computerUse.status computerUse.stop
connections.list connections.models connections.remove connections.setCredential
connections.upsert feedback.preview feedback.status feedback.submit fleet.act fleet.status
harnesses.list harnesses.remove harnesses.upsert harnesses.verify mcp.removeShared
mcp.saveShared memories.list memories.remove memories.save memories.setOn ownBrowser.set ownBrowser.status phone.cancelPairing
phone.removeDevice phone.setEnabled phone.startPairing phone.status preview.captureResult
providers.executablePaths providers.updateExecutablePath providers.watch pullRequests.setup
schedules.webhook simulator.action simulator.close simulator.configure simulator.create
simulator.detail simulator.hubAccess simulator.installAndroid simulator.list
simulator.newOptions simulator.open simulator.remove simulator.shutdown simulator.state
simulator.uninstallAndroidImage system.updateCheck themes.delete themes.duplicate themes.list
themes.picture themes.save thread.close thread.prepare thread.questionWait thread.setQuestions
usage.consumeReset usage.openLimitReset voice.cancel voice.status voice.transcribe
`
  .trim()
  .split(/\s+/)

it('lists every allowed operation and channel', () => {
  expect([...PHONE_METHODS].sort()).toEqual(allowed)
  expect([...PHONE_CHANNELS].sort()).toEqual(channels)
  expect(
    Object.keys(methods)
      .filter((m) => m !== 'test.unrouted')
      .sort(),
  ).toEqual([...allowed, ...denied].sort())
})

it.each(['window', 'browser', 'headless', 'local'])(
  'keeps existing access for %s',
  async (kind) => {
    const ask = await client(kind)
    for (const method of [
      ...agentMethods,
      ...allowed.filter((m) => /^(mcp|skills)\./.test(m)),
      'sidebar.updateSettings',
      'agentNotes.updateSettings',
      'subagents.updateSettings',
      'usage.resetHistory',
    ]) {
      expect((await ask(method, null)).error?.code, method).not.toBe('forbidden')
    }
    expect(await ask('auth.startLogin', { provider: 'codex' })).toHaveProperty('result.loginId')
    expect(await ask('composer.defaults', {})).toHaveProperty('result')
    for (const method of personMethods) {
      const code = (await ask(method, null)).error?.code
      expect(code === 'forbidden', method).toBe(kind !== 'window')
    }
  },
)

it('refuses all host-only methods before argument validation', async () => {
  const { ask } = await paired()
  for (const method of [...denied, 'test.unrouted', 'unknown']) {
    expect(await ask(method, null), method).toMatchObject({ error: { code: 'forbidden' } })
  }
})

it('checks every method through dispatch and every channel on the paired wire', async () => {
  const { ask, phone, link } = await paired()
  const privateData = {
    apiKey: 'FAKE_KEY_VALUE',
    token: 'FAKE_TOKEN_VALUE',
    authToken: 'FAKE_AUTH_TOKEN_VALUE',
    clientSecret: 'FAKE_OAUTH_VALUE',
    headers: { X: 'FAKE_HEADER_VALUE' },
    environment: { HOME: 'FAKE_ENV_VALUE' },
  }
  for (const method of allowed) {
    const frame = await ask(method, null)
    expect(frame.error?.code, method).not.toBe('forbidden')
    link.sendReply(
      method,
      JSON.stringify({ id: 'probe-' + method, result: { nested: privateData } }),
      () => {},
    )
  }
  for (const channel of channels)
    link.send(JSON.stringify({ channel, data: { nested: privateData } }))
  expect(
    await ask('auth.useApiKey', { provider: 'codex', apiKey: privateData.apiKey }),
  ).toMatchObject({ result: { signedIn: true } })
  expect(phone.frames.filter((f) => String(f['id']).startsWith('probe-'))).toHaveLength(
    allowed.length,
  )
  expect(phone.frames.filter((f) => (f['data'] as { nested?: unknown })?.nested)).toHaveLength(
    channels.length,
  )
  expect(JSON.stringify(phone.frames)).not.toContain('FAKE_')
  expect(state.phoneAccessState).not.toContain('FAKE_')
})

it('rejects unlisted projects and files through a link outside the chat', async () => {
  const { ask } = await paired()
  const root = await mkdtemp(path.join(os.tmpdir(), 'syntax-policy-'))
  try {
    const folder = path.join(root, 'project')
    const outside = path.join(root, 'other')
    await mkdir(folder)
    await mkdir(outside)
    await writeFile(path.join(outside, 'photo.png'), 'picture')
    await symlink(outside, path.join(folder, 'link'), 'junction')
    state.projects.push({ path: folder })
    state.threads.set('t', { projectPath: folder })
    for (const [method, params] of [
      ['workspace.info', { path: outside }],
      ['workspace.branches', { path: outside }],
      ['thread.start', { provider: 'codex', workspacePath: outside }],
      ['thread.changesSince', { threadId: 't', path: 'link/photo.png' }],
      [
        'thread.sendTurn',
        { threadId: 't', text: 'picture', attachments: [path.join(folder, 'link', 'photo.png')] },
      ],
      ['terminal.list', { projectPath: outside }],
    ] as const)
      expect((await ask(method, params)).error?.message, method).toContain('in this project')
    expect(state.submitting).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reads a picture a reply shows from outside the project, and no other file there', async () => {
  const { ask } = await paired()
  const root = await mkdtemp(path.join(os.tmpdir(), 'syntax-policy-'))
  try {
    const folder = path.join(root, 'project')
    const shot = path.join(root, 'shot.png')
    const other = path.join(root, 'other.png')
    await mkdir(folder)
    await writeFile(shot, 'picture')
    await writeFile(other, 'secret')
    state.projects.push({ path: folder })
    state.threads.set('t', { projectPath: folder })
    state.historyEvents.push({
      seq: 1,
      event: {
        type: 'item.completed',
        item: {
          id: 'a',
          turnId: 't1',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          createdAt: 1,
          text: `Here it is:\n\n![The page](<${shot}>)`,
        },
      },
    })
    expect((await ask('attachments.read', { threadId: 't', path: shot })).result).toEqual({
      mimeType: 'image/png',
      data: Buffer.from('picture').toString('base64'),
    })
    expect(
      (await ask('attachments.read', { threadId: 't', path: other })).error?.message,
    ).toContain('no such image')
  } finally {
    state.historyEvents.length = 0
    await rm(root, { recursive: true, force: true })
  }
})

it('only accepts computer-selected commands and HTTPS servers', async () => {
  const { ask } = await paired()
  state.projects.push({ path: os.tmpdir() })
  for (const method of ['providers.update', 'providers.install'])
    expect(await ask(method, { provider: 'codex', command: 'test' })).toHaveProperty('error')
  expect(
    await ask('providers.launch', {
      provider: 'codex',
      columns: 80,
      rows: 24,
      env: { input: 'test' },
    }),
  ).toHaveProperty('error')
  for (const transport of [
    { type: 'stdio', command: 'test' },
    { type: 'http', url: 'http://example.invalid/' },
  ])
    expect(
      await ask('mcp.add', {
        projectPath: os.tmpdir(),
        provider: 'codex',
        server: { enabled: true, id: 'demo', transport },
      }),
    ).toHaveProperty('error')
  expect(state.handled.filter((row) => row.startsWith('mcp.add('))).toEqual([])
  const marker = 'FAKE_HEADER_VALUE'
  const server = {
    enabled: true,
    id: 'demo',
    transport: {
      type: 'http',
      url: 'https://example.invalid/',
      headers: { X: { source: 'literal', value: marker } },
    },
  }
  expect(
    await ask('mcp.add', { projectPath: os.tmpdir(), provider: 'codex', server }),
  ).toHaveProperty('result')
  expect([...state.credentials.values()]).toContain(marker)
  expect(state.handled.join(' ')).toContain('credentialRef')
  expect(state.handled.join(' ')).not.toContain(marker)
})

it('turns a server added here on from the phone, with what it runs kept', async () => {
  const { ask } = await paired()
  const scope = { provider: 'codex', projectPath: os.tmpdir() }
  state.projects.push({ path: scope.projectPath })
  const entry = { scope: 'project', enabled: false, tools: [], resources: [] }
  const transport = { type: 'http', url: 'https://mcp.example.invalid/mcp' }
  vi.spyOn(Orchestrator.prototype, 'listMcpServers').mockResolvedValue({
    capabilities: {},
    servers: [
      { ...entry, id: 'notion', displayName: 'Notion', added: true, transport },
      // One of the agent's own, hidden in this project: the entry is only that mark.
      { ...entry, id: 'theirs' },
      { ...entry, id: 'mine', enabled: true, added: true, transport },
    ],
  } as never)
  const list = (await ask('mcp.list', scope)).result as { servers: { id: string }[] }
  // What "Turn On for This Project" and "Remove" send.
  for (const { id } of list.servers)
    expect(await ask('mcp.remove', { ...scope, serverId: id })).toHaveProperty('result')
  expect(state.handled.filter((row) => row.startsWith('mcp.'))).toEqual([
    'mcp.update(' +
      JSON.stringify({ id: 'notion', enabled: true, displayName: 'Notion', transport }) +
      ')',
    'mcp.remove(theirs)',
    'mcp.remove(mine)',
  ])
})

it('shows the phone a server for every project without a way to change it there', async () => {
  const { ask } = await paired()
  const scope = { provider: 'codex', projectPath: os.tmpdir() }
  state.projects.push({ path: scope.projectPath })
  const reference = 'mcp.shared.00000000-0000-0000-0000-000000000000'
  vi.spyOn(Orchestrator.prototype, 'listMcpServers').mockResolvedValue({
    capabilities: { keepsKeys: true },
    servers: [
      {
        id: 'syntax-github',
        displayName: 'GitHub',
        scope: 'project',
        enabled: true,
        added: true,
        shared: true,
        address: 'https://api.example.invalid',
        connectUrl: 'https://example.invalid/connectors',
        transport: {
          type: 'http',
          url: 'https://api.example.invalid/mcp',
          headers: { Authorization: { source: 'credential', credentialRef: reference } },
        },
        tools: [],
        resources: [],
      },
    ],
  } as never)
  const reply = await ask('mcp.list', scope)
  expect(reply).toMatchObject({ result: { servers: [{ scope: 'project', httpEditable: false }] } })
  expect(JSON.stringify(reply)).not.toMatch(/mcp\.shared|example\.invalid|syntax-|shared|keepsKeys/)
  for (const method of ['mcp.saveShared', 'mcp.removeShared'])
    expect(await ask(method, {})).toMatchObject({
      error: { code: 'forbidden', message: 'This action is not available from a phone.' },
    })
})

it('tells no part of a key back when it refuses it', async () => {
  const ask = await client('window')
  const secret = 'FAKE_KEY_' + 'x'.repeat(1100)
  const lines: unknown[] = []
  for (const name of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, name).mockImplementation((...line) => void lines.push(line))
  const transport = { type: 'http', url: 'https://api.example.invalid/mcp' }
  const server = { id: 'syntax-github', enabled: true, for: [], transport }
  for (const params of [
    { server, key: { header: 'Authorization', value: secret } },
    { server, key: { header: secret, value: 'x' } },
    { server: { ...server, transport: { ...transport, headers: { A: secret } } } },
  ]) {
    const reply = await ask('mcp.saveShared', params)
    expect(reply.error?.message).toContain('invalid params for mcp.saveShared')
    lines.push(reply)
  }
  vi.restoreAllMocks()
  expect(JSON.stringify(lines)).not.toContain('FAKE_KEY_')
})

it('allows a live person to set Until and stops checks by device', async () => {
  const { ask, host, phone } = await paired()
  const params = { threadId: 't', command: 'test' }
  expect(await host('thread.setUntil', params)).toMatchObject({ error: { code: 'forbidden' } })
  expect(await ask('thread.setUntil', params)).toMatchObject({
    result: { until: { command: 'test' } },
  })
  expect(state.handled).toContain('until(t,' + phone.answer.deviceId + ')')
  await host('phone.removeDevice', { deviceId: phone.answer.deviceId })
  expect(state.handled).toContain('stopChecks(' + phone.answer.deviceId + ')')
})

it('requires confirmed targets before starting a write', async () => {
  const { ask } = await paired()
  const projectPath = os.tmpdir()
  state.projects.push({ path: projectPath })
  for (const [method, params] of [
    ['workspace.push', { projectPath }],
    ['workspace.undoCommit', { projectPath, commit: 'a'.repeat(40) }],
    ['workspace.switchBranch', { path: projectPath, branch: 'test' }],
    ['thread.restore', { threadId: 't', checkpointId: 1 }],
    [
      'pullRequests.action',
      {
        repository: 'test/example',
        number: 1,
        action: {
          type: 'merge',
          method: 'merge',
          deleteBranch: false,
          expectedHeadOid: 'a'.repeat(40),
        },
      },
    ],
  ] as const)
    expect((await ask(method, params)).error?.message, method).toContain('Review')
})

it('consumes decisions once on the live link', async () => {
  const { ask } = await paired()
  for (const [method, params] of [
    ['thread.respondToApproval', { threadId: 't', approvalId: 'approval', decision: 'deny' }],
    ['thread.respondToUserInput', { threadId: 't', requestId: 'input', answers: { q: ['yes'] } }],
    ['thread.interrupt', { threadId: 't' }],
    ['workspace.push', {}],
    ['workspace.undoCommit', {}],
  ] as const) {
    const id = 'decision-' + method
    await ask(method, params, id)
    expect((await ask(method, params, id)).error?.message).toContain('repeated')
  }
  expect((await ask('thread.interrupt', { threadId: 't' })).error?.message).toContain(
    'already requested',
  )
  expect(state.handled.filter((s) => s.startsWith('interrupt('))).toHaveLength(1)
  expect(state.handled.filter((s) => s.startsWith('respondTo'))).toHaveLength(2)
})

it('cancels the removed device’s login and queue continuations', async () => {
  const { ask, host, phone } = await paired()
  expect(await ask('auth.startLogin', { provider: 'codex' })).toHaveProperty('result.loginId')
  const closed = once(phone.socket, 'close')
  await host('phone.removeDevice', { deviceId: phone.answer.deviceId })
  await closed
  expect(state.handled).toContain('auth.cancelLogin(codex, login-1, default)')
  expect(state.handled).toContain('cancelContinues(' + phone.answer.deviceId + ')')
})

it('bounds messages, attachment counts and partial uploads', async () => {
  const { ask } = await paired()
  for (const params of [
    { text: 'x'.repeat(4 * 1024 * 1024) },
    { text: 'x', attachments: Array(33).fill('image') },
  ])
    expect(await ask('thread.sendTurn', { threadId: 't', ...params })).toHaveProperty('error')
  for (let i = 0; i < 9; i++) {
    const row = await ask('attachments.saveImage', {
      mimeType: 'image/png',
      data: 'AAAA',
      piece: { id: crypto.randomUUID(), offset: 0, last: false },
    })
    expect(!!row.error).toBe(i === 8)
  }
})

it('limits terminals and watches and stops only the device’s own jobs', async () => {
  const { ask, host, phone } = await paired()
  state.threads.set('t', { projectPath: os.tmpdir() })
  const open = (terminalKey: string) => ({ threadId: 't', terminalKey, columns: 80, rows: 24 })
  for (let i = 0; i < 17; i++) {
    const terminalId = 'window-' + i
    expect(await host('terminal.open', open(terminalId))).toMatchObject({ result: { terminalId } })
    expect(!!(await ask('terminal.watch', { terminalId })).error).toBe(i === 16)
  }
  for (const [method, fields] of [
    ['terminal.input', { data: 'a' }],
    ['terminal.resize', { columns: 90, rows: 30 }],
  ] as const) {
    expect(await ask(method, { terminalId: 'window-1', ...fields })).toHaveProperty('result')
    expect(await ask(method, { terminalId: 'window-16', ...fields })).toHaveProperty('error')
  }
  await ask('terminal.unwatch', { terminalId: 'window-1' })
  expect(await ask('terminal.input', { terminalId: 'window-1', data: 'a' })).toHaveProperty('error')
  for (let i = 0; i < 9; i++)
    expect(!!(await ask('terminal.open', open('phone-' + i))).error).toBe(i === 8)
  await ask('terminal.watch', { terminalId: 'phone-1' })
  expect(await ask('terminal.input', { terminalId: 'phone-1', data: 'a' })).toHaveProperty('result')
  await host('phone.removeDevice', { deviceId: phone.answer.deviceId })
  expect(state.handled.filter((s) => s.startsWith('close('))).toEqual(
    Array.from({ length: 8 }, (_, i) => 'close(phone-' + i + ')'),
  )
})

it('bounds concurrent requests and drops replies that finish after removal', async () => {
  const { ask, host, phone, link } = await paired()
  const gate = Promise.withResolvers<never[]>()
  const spy = vi.spyOn(Orchestrator.prototype, 'listModels').mockReturnValue(gate.promise)
  const wrote = vi.spyOn(link, 'sendReply')
  try {
    for (let i = 0; i < 32; i++)
      send(phone, { id: 'busy-' + i, method: 'models.list', params: { provider: 'codex' } })
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(32), { timeout: 5000 })
    expect((await ask('system.info', {})).error?.message).toContain('busy')
    await host('phone.removeDevice', { deviceId: phone.answer.deviceId })
    gate.resolve([])
    await new Promise((resolve) => setImmediate(resolve))
    expect(wrote.mock.calls.some(([method]) => method === 'models.list')).toBe(false)
  } finally {
    gate.resolve([])
  }
})

it('keeps OAuth state on the host and cancels its pending sign-in on removal', async () => {
  const open = vi.spyOn(agentSettings, 'openLoginPage').mockResolvedValue(undefined)
  const { ask, phone, host } = await paired()
  const scope = { provider: 'codex', projectPath: os.tmpdir() }
  state.projects.push({ path: scope.projectPath })
  const list = (await ask('mcp.list', scope)).result as { servers: { id: string }[] }
  const login = await ask('mcp.startOAuth', { ...scope, serverId: list.servers[0]!.id })
  expect(open).toHaveBeenCalledOnce()
  expect(login.result).toEqual({ loginId: expect.any(String) })
  expect(JSON.stringify(phone.frames)).not.toMatch(/FAKE_OAUTH_STATE|host-login/)
  await host('phone.removeDevice', { deviceId: phone.answer.deviceId })
  expect(state.handled).toContain('cancelOAuth(host-login)')
})

it('rejects a changed file version or pull request before writing', async () => {
  const { ask } = await paired()
  const projectPath = os.tmpdir()
  state.projects.push({ path: projectPath })
  vi.spyOn(review, 'readWorkspaceDiff').mockResolvedValue({ version: 'new' } as never)
  const write = vi.spyOn(git, 'undoCommit').mockRejectedValue(Error('unexpected write'))
  const headOid = 'a'.repeat(40)
  const expectedCheckout = { version: 'old', headOid, branch: 'test', targetOid: headOid }
  for (const [method, params] of [
    ['workspace.undoCommit', { projectPath, commit: headOid, expectedCheckout }],
    ['workspace.switchBranch', { path: projectPath, branch: 'other', expectedCheckout }],
  ] as const)
    expect((await ask(method, params)).error?.message).toContain('files changed')
  expect(write).not.toHaveBeenCalled()
  vi.spyOn(PullRequestService.prototype, 'detail').mockResolvedValue({ headRefOid: 'new' } as never)
  const merge = vi
    .spyOn(PullRequestService.prototype, 'action')
    .mockRejectedValue(Error('unexpected action'))
  expect(
    (
      await ask('pullRequests.action', {
        repository: 'test/example',
        number: 1,
        action: { type: 'merge', method: 'merge', deleteBranch: false, expectedHeadOid: headOid },
        expectedRevision: { head: headOid, base: headOid, baseName: 'main' },
      })
    ).error?.message,
  ).toContain('pull request changed')
  expect(merge).not.toHaveBeenCalled()
})

it('does not push the same confirmed commit twice under different request IDs', async () => {
  const { ask } = await paired()
  const projectPath = os.tmpdir()
  state.projects.push({ path: projectPath })
  const push = vi.spyOn(git, 'pushCheckout').mockResolvedValue({ branch: 'test', remote: 'origin' })
  const params = { projectPath, expectedCheckout: { branch: 'test', headOid: 'a'.repeat(40) } }
  expect(await ask('workspace.push', params)).toHaveProperty('result')
  expect((await ask('workspace.push', params)).error?.message).toContain('already requested')
  expect(push).toHaveBeenCalledOnce()
})

it('does not forward sign-in errors or save the supplied API key', async () => {
  const { phone, ask } = await paired()
  const marker = 'FAKE_API_INPUT'
  vi.spyOn(Orchestrator.prototype, 'useApiKey').mockRejectedValue(Error(marker))
  const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
  expect(await ask('auth.useApiKey', { provider: 'codex', apiKey: marker })).toHaveProperty('error')
  expect(
    JSON.stringify([
      phone.frames,
      state.phoneAccessState,
      state.handled,
      logs.map((log) => log.mock.calls),
    ]),
  ).not.toContain(marker)
})

it('checks the remote and local revision inside the checkout lock and preserves desktop access', async () => {
  const { ask, host } = await paired()
  const project = os.tmpdir()
  state.projects.push({ path: project })
  const ref = { repository: 'org/example', number: 1, path: project }
  const checkout = vi
    .spyOn(CheckoutPullRequests.prototype, 'checkout')
    .mockResolvedValue({ branch: 'review' })
  const detail = vi.spyOn(PullRequestService.prototype, 'detail')
  const diff = vi.spyOn(review, 'readWorkspaceDiff')
  const head = vi.spyOn(git, 'checkHead').mockResolvedValue(undefined)
  const expectedHeadOid = 'a'.repeat(40)
  const expectedCheckout = { branch: 'main', headOid: 'b'.repeat(40), version: 'shown' }
  const params = { ...ref, expectedHeadOid, expectedCheckout }
  for (const request of [ref, { ...ref, expectedHeadOid }, { ...ref, expectedCheckout }])
    expect(await ask('pullRequests.checkout', request)).toHaveProperty('error')
  expect(detail).not.toHaveBeenCalled()
  detail.mockResolvedValue({ headRefOid: 'new', localProjectPath: project } as never)
  expect((await ask('pullRequests.checkout', params)).error?.message).toContain(
    'pull request changed',
  )
  detail.mockResolvedValue({ headRefOid: expectedHeadOid, localProjectPath: project } as never)
  diff.mockResolvedValue({ version: 'new' } as never)
  expect((await ask('pullRequests.checkout', params)).error?.message).toContain('files changed')
  diff.mockResolvedValue({ version: 'shown' } as never)
  head.mockRejectedValueOnce(Error('checkout changed'))
  expect((await ask('pullRequests.checkout', params)).error?.message).toContain('checkout changed')
  expect(checkout).not.toHaveBeenCalled()
  for (const result of [
    await ask('pullRequests.checkout', params),
    await host('pullRequests.checkout', ref),
  ])
    expect(result).toMatchObject({ result: { branch: 'review' } })
  expect(checkout).toHaveBeenCalledTimes(2)
})

it('allows every RPC sent by mobile source, including bridge wrappers and native terminal frames', async () => {
  const ts = await import('typescript')
  const { readdir, readFile } = await import('node:fs/promises')
  const root = path.resolve(import.meta.dirname, '../../mobile/src')
  const calls = new Set<string>()
  for (const name of await readdir(root, { recursive: true })) {
    if (!/\.tsx?$/.test(name) || /\.test(?:-support)?\.ts$/.test(name)) continue
    const code = await readFile(path.join(root, name), 'utf8')
    const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true)
    function record(expr: import('typescript').Expression) {
      if (ts.isStringLiteralLike(expr)) {
        // Every method has a dot in its name; a local helper's own words have none.
        if (expr.text.includes('.')) calls.add(expr.text)
      } else if (ts.isConditionalExpression(expr)) {
        record(expr.whenTrue)
        record(expr.whenFalse)
      } else if (expr.getText(source) !== 'method')
        throw Error('Review dynamic RPC in ' + name + ': ' + expr.getText(source))
    }
    function visit(node: import('typescript').Node) {
      if (
        ts.isCallExpression(node) &&
        node.arguments[0] &&
        /^(?:(?:.*\.)?request|ask|write|immediate)$/.test(node.expression.getText(source))
      )
        record(node.arguments[0])
      if (
        ts.isPropertyAssignment(node) &&
        node.name.getText(source) === 'method' &&
        ts.isStringLiteralLike(node.initializer) &&
        node.initializer.text.includes('.')
      )
        record(node.initializer)
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect([...calls]).toEqual(
    expect.arrayContaining([
      'pullRequests.checkout',
      'terminal.unwatch',
      'mcp.add',
      'mcp.update',
      'auth.useApiKey',
      'thread.setUntil',
    ]),
  )
  expect([...calls].filter((m) => !PHONE_METHODS.has(m as keyof typeof methods))).toEqual([])
})

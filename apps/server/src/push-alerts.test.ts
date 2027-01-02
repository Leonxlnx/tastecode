import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { PushAlerts, relayAddress, sealAlert } from './push-alerts.js'
import { handle, limiter, type Delivery } from '../../relay/relay.mts'

const { privateKey, publicKey } = generateKeyPairSync('x25519')
const phone = {
  relay: 'https://example.test',
  publicKey: publicKey.export({ format: 'jwk' }).x!,
  binding: randomBytes(32).toString('base64url'),
  grant: randomBytes(96).toString('base64url'),
  needs: true,
  finished: true,
}
const message = {
  kind: 'approval' as const,
  chat: 'private-chat',
  title: 'Private title',
  event: 'event',
  issued: Date.now(),
}

test.runIf(process.platform === 'darwin')(
  'Swift opens both Node padding sizes and rejects tampering and another pairing',
  () => {
    const root = mkdtempSync(path.join(tmpdir(), 'syntax-push-'))
    try {
      const mobile = path.resolve(import.meta.dirname, '../../mobile')
      const binary = path.join(root, 'open')
      execFileSync('xcrun', [
        'swiftc',
        path.join(mobile, 'modules/tastecode-ui/ios/Push.swift'),
        path.join(mobile, 'targets/AlertVector.swift'),
        '-o',
        binary,
      ])
      const large = { ...message, title: '🌎'.repeat(100) + 'a'.repeat(100) }
      const vectors = [message, large].map((m) => ({
        key: Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url').toString('base64'),
        binding: Buffer.from(phone.binding, 'base64url').toString('base64'),
        ciphertext: sealAlert(phone, m).ciphertext,
      }))
      const bad = Buffer.from(vectors[0]!.ciphertext, 'base64')
      bad[100] ^= 1
      expect(vectors.map((v) => Buffer.from(v.ciphertext, 'base64').length)).toEqual([589, 2125])
      const input = JSON.stringify([
        ...vectors,
        { ...vectors[0], binding: randomBytes(32).toString('base64') },
        { ...vectors[0], ciphertext: bad.toString('base64') },
      ])
      expect(JSON.parse(execFileSync(binary, [], { input, encoding: 'utf8' }))).toEqual([
        message,
        large,
        null,
        null,
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  60000,
)

test('only the silent push gets a grant, rotation keeps it valid, expiration and APNs 410 revoke it', async () => {
  vi.useFakeTimers()
  const sent: Delivery[] = []
  const services = {
    keys: [randomBytes(32)],
    now: Date.now(),
    allow: limiter(),
    send: async (d: Delivery) => {
      sent.push(d)
      return 200
    },
  }
  const post = (path: string, data: unknown) =>
    handle(
      { path, method: 'POST', address: 'test', body: Buffer.from(JSON.stringify(data)) },
      services,
    )
  const registration = {
    attempt: randomBytes(16).toString('hex'),
    token: randomBytes(32).toString('hex'),
    environment: 'sandbox',
  }
  expect(await post('/v1/register', { ...registration, extra: true })).toBe(400)
  expect(await post('/v1/register', registration)).toBe(202)
  expect(sent[0]?.alert).toBe(false)
  const { grant } = sent[0]!.payload as { grant: string }
  services.keys.unshift(randomBytes(32))
  const body = sealAlert({ ...phone, grant }, message)
  const legacy = Buffer.from(grant, 'base64url')
  expect(legacy[0]).toBe(2)
  legacy[0] = 1
  expect(await post('/v1/push', { ...body, grant: legacy.toString('base64url') })).toBe(410)
  expect(await post('/v1/push', body)).toBe(202)
  expect(sent[1]?.token).toBe(registration.token)
  expect(JSON.stringify(sent[1]?.payload)).not.toContain(message.title)
  expect(await post('/v1/push', { ...body, collapse: 'raw-chat-id' })).toBe(400)
  expect(await post('/v1/push', { ...body, grant: phone.grant })).toBe(410)
  expect(await post('/v1/push', { ...body, ciphertext: 'x'.repeat(5000) })).toBe(413)
  services.send = async () => 410
  expect(await post('/v1/push', body)).toBe(410)
  services.now += 14 * 86400000 - 1
  services.send = async () => 200
  expect(await post('/v1/push', body)).toBe(202)
  services.now++
  expect(await post('/v1/push', body)).toBe(410)
  expect(await post('/v1/register', registration)).toBe(202)
  expect(await post('/v1/register', registration)).toBe(202)
  expect(await post('/v1/register', registration)).toBe(429)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
test('silent baseline, quick answers, foreground, per-device choices, replacement, withdrawal and revocation', async () => {
  vi.useFakeTimers()
  const send = vi.fn(async () => new Response(null, { status: 202 }))
  vi.stubGlobal('fetch', send)
  const drop = vi.fn()
  let foreground = false
  let devices = [
    { id: 'a', push: phone },
    { id: 'b', push: { ...phone, needs: false, finished: false } },
  ]
  let status = 'approval'
  const alerts = new PushAlerts(
    () => devices,
    () => foreground,
    drop,
    () => [{ sessions: [{ id: 'x', title: 't', status }] }] as never,
    'https://example.test',
  )
  const tick = async (state: string, ms = 4000) => {
    status = state
    alerts.refresh()
    await vi.advanceTimersByTimeAsync(ms)
  }
  await tick('approval')
  await tick('working')
  await tick('input', 200)
  await tick('working')
  foreground = true
  await tick('failed')
  foreground = false
  await tick('working')
  expect(send).not.toHaveBeenCalled()
  await tick('approval')
  await tick('approval')
  expect(send).toHaveBeenCalledTimes(1)
  await tick('working')
  const calls = send.mock.calls as unknown as [string, { body: string }][]
  const bodies = calls.map((c) => JSON.parse(c[1].body))
  expect(bodies.map((b) => b.kind)).toEqual(['alert', 'withdraw'])
  expect(bodies[0].collapse).toBe(bodies[1].collapse)
  send.mockResolvedValueOnce(new Response(null, { status: 410 }))
  await tick('idle')
  expect(drop).toHaveBeenCalledWith('a')
  await tick('input', 100)
  devices = []
  await tick('input')
  expect(send).toHaveBeenCalledTimes(3)
  alerts.close()
})

test('no remote cleartext or URL credentials', () => {
  expect(relayAddress('http://127.0.0.1:4318')).toBe('http://127.0.0.1:4318')
  for (const url of [
    undefined,
    'https://user@example.com',
    'http://example.test',
    'https://example.test/path',
    'http://127.0.0.1.evil',
  ])
    expect(relayAddress(url)).toBeUndefined()
})

// Use the source contracts while the live desktop keeps its previous compiled copy.
vi.mock('@harness/contracts', () => import('../../../packages/contracts/src/index.js'))
test('a persisted grant stays private and is deleted with the device', async () => {
  const { PhoneAccess, PHONE_METHODS } = await import('./phone-access.js')
  const { methods } = await import('@harness/contracts')
  for (const name of ['alerts.status', 'alerts.register', 'alerts.unregister'] as const) {
    expect(PHONE_METHODS.has(name)).toBe(true)
    expect(methods[name]).toBeDefined()
  }
  expect(methods['alerts.register'].params.safeParse({ ...phone, deviceId: 'b' }).success).toBe(
    false,
  )
  const device = {
    id: 'a',
    name: 'Phone',
    pairedAt: 10,
    publicKey: randomBytes(32).toString('base64url'),
  }
  vi.useFakeTimers()
  const { removalProof } = await import('./push-alerts-phone.js')
  const secrets = new Map<string, string>()
  let stored = JSON.stringify({ enabled: false, devices: [{ ...device, push: phone }] })
  const changed = vi.fn()
  const load = () =>
    new PhoneAccess({
      available: true,
      vault: {
        read: (id) => secrets.get(id)!,
        write: (id, v) => {
          secrets.set(id, v)
        },
        remove: (id) => {
          secrets.delete(id)
        },
      },
      serverName: 'Computer',
      store: {
        phoneAccessState: () => stored,
        setPhoneAccessState: (value) => {
          stored = value
        },
      },
      keys: { read: () => undefined, write: vi.fn() },
      onConnection: vi.fn(),
      onChanged: changed,
    })
  const first = load()
  expect(stored).not.toContain(phone.grant)
  first.setPush('a', phone)
  expect(stored).not.toContain(phone.grant)
  expect(stored).not.toContain(phone.binding)
  expect(secrets.get('a')).toContain(phone.grant)
  await first.close()
  const again = load()
  expect(again.status().devices).toHaveLength(1)
  expect(JSON.stringify(again.status())).not.toContain(phone.grant)
  again.cancelPush('new-link', removalProof(randomBytes(32).toString('base64url')))
  expect(secrets.has('a')).toBe(true)
  again.cancelPush('new-link', removalProof(phone.binding))
  expect(secrets.size).toBe(0)
  again.setPush('a', phone)
  await vi.advanceTimersByTimeAsync(23 * 3600000)
  again.setPush('a', phone)
  await vi.advanceTimersByTimeAsync(2 * 3600000)
  expect(secrets.has('a')).toBe(true)
  await vi.advanceTimersByTimeAsync((14 * 24 - 2) * 3600000)
  expect(secrets.size).toBe(0)
  again.setPush('a', phone)
  again.removeDevice('a')
  expect(secrets.size).toBe(0)
  expect(stored).not.toContain(phone.grant)
  expect(stored).not.toContain(phone.binding)
  expect(JSON.stringify(changed.mock.calls)).not.toContain(phone.grant)
})

test('the relay limits each grant across addresses and does not print failed sends', async () => {
  vi.useFakeTimers()
  const log = vi.fn()
  vi.stubGlobal('console', { ...console, log, error: log, warn: log, info: log })
  let grant = ''
  const services = {
    keys: [randomBytes(32)],
    now: Date.now(),
    allow: limiter(),
    send: async (d: Delivery) => {
      if (!d.alert) {
        grant = (d.payload as { grant: string }).grant
        return 200
      }
      throw Error(JSON.stringify(d))
    },
  }
  const request = (path: string, data: unknown, address: string) =>
    handle({ path, method: 'POST', address, body: Buffer.from(JSON.stringify(data)) }, services)
  expect(
    await request(
      '/v1/register',
      {
        attempt: randomBytes(16).toString('hex'),
        token: randomBytes(32).toString('hex'),
        environment: 'production',
      },
      'phone',
    ),
  ).toBe(202)
  const body = sealAlert({ ...phone, grant }, message)
  for (let i = 0; i < 60; i++) expect(await request('/v1/push', body, String(i))).toBe(503)
  expect(await request('/v1/push', body, 'other')).toBe(429)
  expect(log).not.toHaveBeenCalled()
})

test('delivery checks both phones at send time, local wins, sleep and removal cancel', async () => {
  vi.useFakeTimers()
  const send = vi.fn(async () => new Response(null, { status: 202 }))
  vi.stubGlobal('fetch', send)
  let devices = [
    { id: 'a', push: phone },
    { id: 'b', push: { ...phone, grant: randomBytes(96).toString('base64url') } },
  ]
  let front = true
  let status = 'working'
  const alerts = new PushAlerts(
    () => devices,
    () => front,
    vi.fn(),
    () => [{ sessions: [{ id: 'x', title: 'chat', status }] }] as never,
    phone.relay,
  )
  alerts.refresh()
  status = 'approval'
  alerts.refresh()
  alerts.local('a', 'x', 'approval')
  front = false
  await vi.advanceTimersByTimeAsync(3500)
  expect(send).toHaveBeenCalledTimes(1)
  expect(
    JSON.parse((send.mock.calls as unknown as [string, { body: string }][])[0]![1].body).grant,
  ).toBe(devices[1]!.push.grant)
  status = 'working'
  alerts.refresh()
  await vi.advanceTimersByTimeAsync(1)
  send.mockClear()
  status = 'input'
  alerts.refresh()
  vi.setSystemTime(Date.now() + 3600000)
  await vi.advanceTimersByTimeAsync(3500)
  expect(send).not.toHaveBeenCalled()
  status = 'approval'
  alerts.refresh()
  devices = []
  await vi.advanceTimersByTimeAsync(3500)
  expect(send).not.toHaveBeenCalled()
  alerts.close()
})

test('transient failures retry three times with the same envelope and stop on state change', async () => {
  vi.useFakeTimers()
  const send = vi.fn(async () => new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', send)
  let status = 'working'
  const alerts = new PushAlerts(
    () => [{ id: 'a', push: phone }],
    () => false,
    vi.fn(),
    () => [{ sessions: [{ id: 'x', title: 'chat', status }] }] as never,
    phone.relay,
  )
  alerts.refresh()
  status = 'failed'
  alerts.refresh()
  await vi.advanceTimersByTimeAsync(10000)
  expect(send).toHaveBeenCalledTimes(4)
  const bodies = () =>
    (send.mock.calls as unknown as [string, { body: string }][]).map((c) => c[1].body)
  expect(new Set(bodies()).size).toBe(1)
  status = 'working'
  alerts.refresh()
  expect(send).toHaveBeenCalledTimes(4)
  status = 'idle'
  alerts.refresh()
  await vi.advanceTimersByTimeAsync(301)
  status = 'working'
  alerts.refresh()
  await vi.advanceTimersByTimeAsync(10000)
  expect(bodies().filter((b) => JSON.parse(b).kind === 'alert')).toHaveLength(5)
  alerts.close()
})

test('phone settings and inventory never forward provider configuration', async () => {
  const { phoneResult } = await import('./push-alerts-phone.js')
  const { PHONE_METHODS, PhoneLinkSocket } = await import('./phone-access.js')
  expect(PhoneLinkSocket.prototype.accepts('mcp.oauth')).toBe(false)
  expect(PhoneLinkSocket.prototype.accepts('mcp.changed')).toBe(true)
  const secret = randomBytes(32).toString('hex')
  const item = {
    id: 'one',
    name: 'visible',
    label: 'visible',
    home: secret,
    email: secret,
    source: secret,
    transport: secret,
    args: [secret],
    startup: { state: 'failed', message: secret },
    tools: [{ name: 'read', inputSchema: { secret } }],
    resources: [{ uri: secret }],
  }
  const value = {
    servers: [item],
    capabilities: { inventory: true },
    skills: [item],
    errors: [item],
    accounts: [item],
    active: {},
    secret,
  }
  for (const method of [
    'mcp.list',
    'skills.list',
    'accounts.list',
    'agentNotes.settings',
  ] as const) {
    expect(JSON.stringify(phoneResult(method, value))).not.toContain(secret)
  }
  expect(phoneResult('subagents.settings', { accounts: 'same', secret })).toEqual({
    accounts: 'same',
  })
  expect(PHONE_METHODS.has('pullRequests.setup')).toBe(false)
  expect(PHONE_METHODS.has('backgroundModel.settings')).toBe(true)
  expect(
    phoneResult('backgroundModel.settings', {
      preference: { mode: 'automatic', secret },
      sources: [],
      secret,
    }),
  ).toEqual({ preference: { mode: 'automatic' }, sources: [] })
  const { inventoryId } = await import('./push-alerts-phone.js')
  const view = phoneResult('skills.list', value) as { skills: { id: string }[] }
  expect(inventoryId([item], view.skills[0]!.id)).toBe(item.id)
  expect(() => inventoryId([item], 'invalid')).toThrow()
})

test('all push channels have an explicit phone decision', async () => {
  const { channels } = await import('@harness/contracts')
  const { PHONE_CHANNELS, PhoneLinkSocket } = await import('./phone-access.js')
  const denied = [
    'preview.captureRequested',
    'preview.captureCancelled',
    'browser.command',
    'browser.commandCancelled',
    'app.command',
    'auth.event',
    'mcp.oauth',
    'usage.changed',
    'usage.limits',
    'chatImport.progress',
    'fleet.changed',
    'storage.full',
    'phone.changed',
    'computerUse.changed',
    'ownBrowser.changed',
    'simulator.changed',
    'simulator.opened',
    'themes.changed',
    'memories.changed',
    'folders.changed',
    'contexts.changed',
  ]
  expect([...PHONE_CHANNELS, ...denied].sort()).toEqual(Object.keys(channels).sort())
  for (const c of [...denied, 'unknown.event'])
    expect(PhoneLinkSocket.prototype.accepts(c)).toBe(false)
  const { phoneResult } = await import('./push-alerts-phone.js')
  expect(phoneResult('auth.status', { signedIn: true, email: 'hidden', plan: 'hidden' })).toEqual({
    signedIn: true,
  })
})

test('old grant bytes disappear from the database and WAL', async () => {
  const { Store } = await import('./store.js')
  const fs = await import('node:fs')
  const folder = mkdtempSync(path.join(tmpdir(), 'scrub-alerts-'))
  const file = path.join(folder, 'store.db')
  const db = new Store(file)
  try {
    const prior = JSON.stringify({ enabled: true, devices: [{ id: 'one', push: phone }] })
    db.setPhoneAccessState(prior)
    const { DatabaseSync } = await import('node:sqlite')
    const other = new DatabaseSync(file)
    other.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    other.close()
    expect(fs.readFileSync(file).includes(phone.grant)).toBe(true)
    db.setPhoneAccessState(prior + ' ')
    expect(fs.readFileSync(file + '-wal').includes(phone.grant)).toBe(true)
    expect(JSON.parse(db.phoneAccessState()!)).toEqual({ enabled: true, devices: [{ id: 'one' }] })
    for (const f of [file, file + '-wal'])
      expect(fs.readFileSync(f).includes(phone.grant)).toBe(false)
  } finally {
    db.close()
    rmSync(folder, { force: true, recursive: true })
  }
})

test('a locked vault leaves deletion pending through restart', async () => {
  vi.useFakeTimers()
  const { PhoneAccess } = await import('./phone-access.js')
  let stored = JSON.stringify({
    enabled: false,
    devices: [{ id: 'one', name: 'phone', publicKey: 'key', pairedAt: 1 }],
  })
  let locked = true
  const remove = vi.fn(() => {
    if (locked) throw Error('locked')
  })
  const load = () =>
    new PhoneAccess({
      available: true,
      serverName: 'test',
      vault: { read: () => undefined, write: vi.fn(), remove },
      store: {
        phoneAccessState: () => stored,
        setPhoneAccessState: (v) => {
          stored = v
        },
      },
      keys: { read: () => undefined, write: vi.fn() },
      onConnection: vi.fn(),
      onChanged: vi.fn(),
    })
  const first = load()
  first.setPush('one', phone)
  first.removeDevice('one')
  expect(JSON.parse(stored).eraseAlerts).toEqual(['one'])
  await first.close()
  const second = load()
  locked = false
  await vi.advanceTimersByTimeAsync(1100)
  expect(JSON.parse(stored).eraseAlerts).toBeUndefined()
  expect(remove).toHaveBeenLastCalledWith('one')
  await second.close()
})

test('four simultaneous sends at most and one Retry-After pause for all chats', async () => {
  vi.useFakeTimers()
  let status = 'working'
  const alerts = new PushAlerts(
    () => [{ id: 'phone', push: phone }],
    () => false,
    vi.fn(),
    () =>
      [
        {
          sessions: Array.from({ length: 10 }, (_, i) => ({
            id: String(i),
            title: 'chat',
            status,
          })),
        },
      ] as never,
    phone.relay,
  )
  const release: Array<(r: Response) => void> = []
  const send = vi.fn(() => new Promise<Response>((resolve) => release.push(resolve)))
  vi.stubGlobal('fetch', send)
  alerts.refresh()
  status = 'idle'
  alerts.refresh()
  await vi.advanceTimersByTimeAsync(301)
  expect(send).toHaveBeenCalledTimes(4)
  release.shift()!(new Response(null, { status: 429, headers: { 'retry-after': '4' } }))
  for (const finish of release.splice(0)) finish(new Response(null, { status: 202 }))
  await vi.advanceTimersByTimeAsync(3999)
  expect(send).toHaveBeenCalledTimes(4)
  await vi.advanceTimersByTimeAsync(1)
  expect(send).toHaveBeenCalledTimes(5)
  await vi.advanceTimersByTimeAsync(500)
  expect(send).toHaveBeenCalledTimes(6)
  alerts.close()
  for (const finish of release) finish(new Response(null, { status: 202 }))
})

test('successful vault cleanup during startup does not keep a valid phone locked out', async () => {
  const { PhoneAccess } = await import('./phone-access.js')
  let saved = JSON.stringify({ enabled: false, devices: [], eraseAlerts: ['old'] })
  const remove = vi.fn()
  const access = new PhoneAccess({
    available: true,
    serverName: 'test',
    vault: { read: () => undefined, write: vi.fn(), remove },
    store: {
      phoneAccessState: () => saved,
      setPhoneAccessState: (value) => {
        saved = value
      },
    },
    keys: { read: () => undefined, write: vi.fn() },
    onConnection: vi.fn(),
    onChanged: vi.fn(),
  })
  expect(remove).toHaveBeenCalledWith('old')
  expect(JSON.parse(saved).eraseAlerts).toBeUndefined()
  await access.close()
})

test('each filtered phone reply still satisfies its wire contract', async () => {
  const { methods } = await import('@harness/contracts')
  const { phoneResult } = await import('./push-alerts-phone.js')
  const model = { preference: { mode: 'automatic' }, sources: [] }
  const fixtures = {
    'auth.status': { signedIn: true },
    'mcp.list': {
      servers: [
        {
          id: 'one',
          scope: 'global',
          enabled: true,
          auth: { status: 'authenticated', method: 'oauth' },
          tools: [{ name: 'read', inputSchema: {} }],
          resources: [],
          resourceTemplates: [],
        },
      ],
      capabilities: {
        inventory: true,
        add: true,
        update: true,
        remove: true,
        reload: true,
        startOAuth: true,
        cancelOAuth: true,
      },
    },
    'skills.list': {
      skills: [
        {
          id: 'one',
          name: 'test',
          description: 'test',
          enabled: true,
          source: { type: 'folder', path: 'private' },
          scope: 'project',
          dependencyErrors: [],
        },
      ],
      errors: [],
      capabilities: { inventory: true, configure: true, install: true },
    },
    'accounts.list': {
      accounts: [{ id: 'default', provider: 'codex', label: 'test', managed: false }],
      active: {},
    },
    'backgroundModel.settings': model,
    'backgroundModel.updateSettings': model,
    'agentNotes.settings': { replyFirst: true },
    'agentNotes.updateSettings': { replyFirst: false },
    'subagents.settings': { accounts: 'same' },
    'subagents.updateSettings': { otherProviders: true },
  }
  for (const key of Object.keys(fixtures) as (keyof typeof fixtures)[]) {
    const schema = methods[key].result
    const reply = phoneResult(key, schema.parse(fixtures[key]))
    expect(JSON.stringify(reply)).not.toContain('private')
    expect(schema.parse(reply)).toEqual(reply)
  }
})

test('throttled alerts expire, coalesce, respect a cap and leave no waiters on shutdown', async () => {
  vi.useFakeTimers()
  let status = 'working',
    count = 1
  const send = vi.fn(
    async () => new Response(null, { status: 429, headers: { 'retry-after': '120' } }),
  )
  vi.stubGlobal('fetch', send)
  const alerts = new PushAlerts(
    () => [{ id: 'test', push: phone }],
    () => false,
    vi.fn(),
    () =>
      [
        {
          sessions: Array.from({ length: count }, (_, i) => ({
            id: String(i),
            title: 'chat',
            status,
          })),
        },
      ] as never,
    phone.relay,
  )
  const waiting = () => alerts['queue']['waiting'].size
  alerts.refresh()
  status = 'idle'
  alerts.refresh()
  await vi.advanceTimersByTimeAsync(1100)
  for (let i = 0; i < 20; i++) {
    status = i % 2 ? 'working' : 'input'
    alerts.refresh()
  }
  expect(waiting()).toBe(1)
  await vi.advanceTimersByTimeAsync(25001)
  expect(waiting()).toBe(0)
  count = 200
  alerts.refresh()
  status = 'idle'
  alerts.refresh()
  await vi.advanceTimersByTimeAsync(301)
  expect(waiting()).toBe(128)
  alerts.local('test', '0', 'finished')
  expect(waiting()).toBe(127)
  alerts.changed()
  alerts.close()
  expect(waiting()).toBe(0)
  await vi.advanceTimersByTimeAsync(130000)
  expect(send).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

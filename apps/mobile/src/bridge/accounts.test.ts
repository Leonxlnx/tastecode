import { afterEach, expect, it, vi } from 'vitest'
import { actions, write } from './accounts'
import { IndeterminateError } from '../link/errors'
const fake = vi.hoisted(() => ({ request: vi.fn(), phase: 'open' }))
vi.mock('../state/app', () => ({
  catalog: {},
  pairing: { get: () => ({ key: 'test-computer' }) },
  connection: {
    request: fake.request,
    modelConnections: {
      list: () => fake.request('connections.list', {}),
      upsert: (params: Parameters<typeof write<'connections.upsert'>>[1]) =>
        write('connections.upsert', params),
      setCredential: (params: Parameters<typeof write<'connections.setCredential'>>[1]) =>
        write('connections.setCredential', params),
    },
    status: {
      get: () => ({ phase: fake.phase }),
    },
  },
}))
afterEach(() => {
  fake.phase = 'open'
  vi.clearAllMocks()
})
it('never queues or retries an unconfirmed key', async () => {
  fake.request.mockRejectedValueOnce(new IndeterminateError('lost'))
  const result = write('auth.useApiKey', { provider: 'codex', apiKey: 'fake-write-only-value' })
  fake.phase = 'waiting'
  await expect(result).rejects.toThrow('did not confirm')
  fake.phase = 'open'
  expect(fake.request).toHaveBeenCalledOnce()
})
it('refuses writes offline and sends only the provider for an update', async () => {
  fake.phase = 'waiting'
  await expect(write('providers.install', { provider: 'grok' })).rejects.toThrow()
  expect(fake.request).not.toHaveBeenCalled()
  fake.phase = 'open'
  fake.request.mockResolvedValueOnce({ terminalId: 'right' })
  const result = write('providers.update', { provider: 'grok' })
  expect(fake.request).toHaveBeenCalledWith('providers.update', { provider: 'grok' })
  await expect(result).resolves.toEqual({ terminalId: 'right' })
})
it('requires a new key before saving a different address', async () => {
  fake.request.mockResolvedValue({
    connections: [{ id: 'one', credentialConfigured: true, baseUrl: 'https://old.invalid' }],
  })
  await expect(
    actions['accounts.connection']!({
      type: 'accounts.connection',
      id: 'one',
      address: 'https://new.invalid',
      name: 'test',
      preset: 'custom',
      transport: 'openai-compatible',
      enabled: true,
    }),
  ).rejects.toThrow('new key')
  expect(fake.request.mock.calls.map(([method]) => method)).toEqual(['connections.list'])
})
it('does not expose account folders or launch commands in a saved directory', async () => {
  const secret = 'fake-private-value'
  const replies = {
    'providers.list': {
      providers: [
        { id: 'grok', displayName: 'Grok', installed: true, setup: { installCommand: secret } },
      ],
    },
    'accounts.list': {
      accounts: [{ id: 'work', label: 'Work', provider: 'grok', managed: true, home: secret }],
      active: {},
    },
    'accounts.detect': { found: [{ provider: 'grok', label: 'Other', home: secret }] },
    'providers.roster': { keys: null },
    'providers.updates': { updates: [] },
    'connections.list': { connections: [] },
    'acp.agents': { agents: [] },
  }
  fake.request.mockImplementation(
    async (method: string) => Object.entries(replies).find(([name]) => name === method)?.[1],
  )
  const data = await actions['accounts.directory']!({ type: 'accounts.directory' })
  expect(JSON.stringify(data)).not.toContain(secret)
  expect(data).toMatchObject({ agents: [{ found: ['Other'], accounts: [{ label: 'Work' }] }] })
})

it('hides unsupported connections and strips extra fields from a compatible server', async () => {
  const base = new Map<string, unknown>(
    Object.entries({
      'providers.list': { providers: [] },
      'providers.roster': { keys: [] },
      'accounts.list': { accounts: [], active: {} },
    }),
  )
  fake.request.mockImplementation(async (method: string) => {
    if (base.has(method)) return base.get(method)
    throw Error('Unknown method')
  })
  const directory = () => actions['accounts.directory']!({ type: 'accounts.directory' })
  expect(JSON.stringify(await directory())).not.toContain('connections')
  base.set('connections.list', {
    connections: [
      {
        id: 'one',
        displayName: 'Test',
        credentialConfigured: true,
        apiKey: 'private-fake',
        token: 'private-fake',
      },
    ],
  })
  expect(JSON.stringify(await directory())).not.toContain('private-fake')
  expect(await directory()).toMatchObject({ connections: [{ credentialConfigured: true }] })
})
it('sends a key only after confirming the destination and never echoes the key', async () => {
  const secret = 'fake-write-only'
  fake.request.mockImplementation(async (method: string, params) => {
    if (method === 'connections.list') return { connections: [] }
    if (method === 'connections.upsert') return { connection: params }
    return { credentialConfigured: true, apiKey: secret }
  })
  const result = await actions['accounts.connection']!({
    type: 'accounts.connection',
    name: 'Test',
    id: 'one',
    key: secret,
    address: 'https://example.invalid/v1',
    preset: 'custom',
    transport: 'openai-compatible',
    enabled: true,
  })
  expect(fake.request).toHaveBeenCalledTimes(3)
  expect(JSON.stringify(fake.request.mock.calls.slice(0, 2))).not.toContain(secret)
  expect(fake.request).toHaveBeenLastCalledWith('connections.setCredential', {
    connectionId: 'one',
    apiKey: secret,
  })
  expect(result).toEqual({})
})
it('sends only an offered agent id with the provider to install', async () => {
  fake.request.mockResolvedValueOnce({ terminalId: 'fake' })
  const result = actions['accounts.terminal']!({
    type: 'accounts.terminal',
    job: 'install',
    provider: 'acp',
    agent: 'demo',
    command: 'ignored',
  })
  expect(fake.request).toHaveBeenCalledWith('providers.install', { provider: 'acp', agent: 'demo' })
  await expect(result).resolves.toEqual({ terminalId: 'fake' })
})
it('says who is signed in for an agent whose own answer is still unknown', async () => {
  fake.request.mockImplementation((method: string, params: { provider?: string }) => {
    const replies = {
      'providers.list': {
        providers: ['antigravity', 'cursor', 'grok'].map((id) => ({
          id,
          displayName: id,
          installed: true,
          auth: 'unknown',
        })),
      },
      'providers.roster': { keys: ['antigravity', 'cursor', 'grok'] },
      'accounts.list': { accounts: [], active: {} },
      'accounts.detect': { found: [] },
      'providers.updates': { updates: [] },
      'acp.agents': { agents: [] },
      'connections.list': { connections: [] },
      'accounts.pool': {
        accounts:
          params.provider === 'antigravity'
            ? [{ accountId: 'default', status: 'ready', windows: [{ usedPercent: 4 }] }]
            : [],
      },
      'auth.status': { signedIn: params.provider === 'cursor' ? false : undefined },
    }
    return Promise.resolve(Object.entries(replies).find(([name]) => name === method)?.[1])
  })
  const read = () => actions['accounts.directory']!({ type: 'accounts.directory' })
  // The list is there before the slow tools answer, and is read again when they did.
  expect(await read()).toMatchObject({
    agents: [
      { state: 'Signed in' },
      { state: 'Checking sign-in…' },
      { state: 'Checking sign-in…' },
    ],
  })
  await vi.waitFor(async () =>
    expect(await read()).toMatchObject({
      agents: [{ state: 'Signed in' }, { state: 'Signed out' }, { state: 'Installed' }],
    }),
  )
  // Plan limits already prove the first one, and reading the page again asks nobody twice.
  expect(
    fake.request.mock.calls.filter(([method]) => method === 'auth.status').map(([, p]) => p),
  ).toEqual([{ provider: 'cursor' }, { provider: 'grok' }])
})

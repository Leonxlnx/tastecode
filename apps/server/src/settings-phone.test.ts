import { expect, it, vi } from 'vitest'
import type { McpServerConfig } from '@harness/contracts'
import { PhoneLinkSocket } from './phone-access.js'
import { phoneResult } from './push-alerts-phone.js'
import { retirePhoneHeaders, savePhoneServer } from './settings-phone.js'

const marker = 'FAKE-MCP-PRIVATE-VALUE'
const http = {
  id: 'demo',
  enabled: true,
  transport: {
    type: 'http',
    url: 'https://example.invalid/mcp',
    headers: { Authorization: { source: 'literal', value: marker } },
  },
} satisfies McpServerConfig

it('sends only inventory metadata and never forwards credentials or provider diagnostics', () => {
  const hidden = { environment: { KEY: marker }, token: marker, headers: http.transport.headers }
  const reply = phoneResult('mcp.list', {
    capabilities: { inventory: true, ...hidden },
    servers: [
      {
        ...http,
        ...hidden,
        startup: { state: 'failed', message: marker },
        tools: [{ name: 'read', description: marker, inputSchema: hidden }],
      },
      { id: 'local', transport: { type: 'stdio', command: marker, ...hidden }, tools: [] },
    ],
  })
  expect(JSON.stringify(reply)).not.toContain(marker)
  const socket = PhoneLinkSocket.prototype
  const scope = { provider: 'api', projectPath: '/project' }
  expect(socket.accepts('mcp.changed', scope)).toBe(true)
  expect(socket.accepts('mcp.changed', { ...scope, ...hidden })).toBe(false)
  expect(socket.accepts('mcp.oauth', hidden)).toBe(false)
  expect(() =>
    phoneResult('mcp.startOAuth', {
      loginId: 'one',
      authUrl: 'https://example.invalid/?access_token=' + marker,
    }),
  ).toThrow()
})

it('stores references only and rolls back a failed save', () => {
  const vault = { write: vi.fn(), remove: vi.fn() }
  const save = vi.fn()
  savePhoneServer(http, save, vault)
  expect(vault.write).toHaveBeenCalledWith(expect.stringMatching(/^mcp\.phone\./), marker)
  expect(JSON.stringify(save.mock.calls)).not.toContain(marker)
  expect(() =>
    savePhoneServer(
      http,
      () => {
        throw Error('failed')
      },
      vault,
    ),
  ).toThrow('failed')
  expect(vault.remove).toHaveBeenCalledWith(vault.write.mock.calls[1]![0])
})

it('rejects launch commands, credential references, insecure headers and URL credentials', () => {
  const vault = { write: vi.fn(), remove: vi.fn() }
  const save = vi.fn()
  for (const transport of [
    { type: 'stdio', command: 'tool' },
    { ...http.transport, headers: { Key: { source: 'credential', credentialRef: 'existing' } } },
    { ...http.transport, url: 'http://example.invalid/' },
    { ...http.transport, url: 'https://example.invalid/?key=example' },
  ] as const)
    expect(() => savePhoneServer({ ...http, transport }, save, vault)).toThrow()
  expect(save).not.toHaveBeenCalled()
  expect(vault.write).not.toHaveBeenCalled()
})

it('keeps only the name of a server the phone switches off, never what it would run', () => {
  const save = vi.fn()
  for (const transport of [
    { type: 'stdio', command: 'tool' },
    { ...http.transport, headers: { Key: { source: 'credential', credentialRef: 'existing' } } },
  ] as const)
    savePhoneServer({ id: 'demo', enabled: false, displayName: 'Demo', transport }, save)
  expect(save.mock.calls).toEqual([
    [{ id: 'demo', enabled: false }],
    [{ id: 'demo', enabled: false }],
  ])
})

it('retires only the replaced project header from the phone vault', () => {
  const remove = vi.fn()
  const ref = 'mcp.phone.00000000-0000-0000-0000-000000000000'
  const entry = {
    enabled: true,
    scope: 'project',
    transport: {
      type: 'http',
      url: http.transport.url,
      headers: {
        A: { source: 'credential', credentialRef: ref },
        B: { source: 'credential', credentialRef: 'user-supplied' },
      },
    },
  } as const
  retirePhoneHeaders({ ...entry, scope: 'global' }, remove)
  expect(remove).not.toHaveBeenCalled()
  retirePhoneHeaders(entry, remove)
  expect(remove).toHaveBeenCalledExactlyOnceWith(ref)
})

it('seeds missing desktop values once and applies only explicit changes', async () => {
  const { Store } = await import('./store.js')
  const { methods } = await import('@harness/contracts')
  const store = new Store(':memory:')
  try {
    expect(store.workPreferences()).toEqual({})
    store.updateWorkPreferences({ whileWorking: 'now' })
    store.updateWorkPreferences(
      {
        whileWorking: 'queue',
        bullets: false,
        thinking: true,
        notify: 'all',
        limitDisplay: 'remaining',
      },
      true,
    )
    store.updateWorkPreferences({ notify: 'off' })
    store.updateWorkPreferences({ notify: 'all', bullets: true }, true)
    expect(store.workPreferences()).toEqual({
      whileWorking: 'now',
      bullets: false,
      thinking: true,
      notify: 'off',
      limitDisplay: 'remaining',
    })
    for (const changes of [
      {},
      { notify: 'sometimes' },
      { thinking: 'false' },
      { command: 'unexpected' },
    ]) {
      expect(methods['preferences.update'].params.safeParse({ changes }).success).toBe(false)
    }
  } finally {
    store.close()
  }
})

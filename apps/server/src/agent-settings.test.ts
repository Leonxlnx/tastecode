import { expect, it, vi } from 'vitest'
import type { MethodName } from '@harness/contracts'
import {
  agentMethods,
  activeComposerChoice,
  PhoneLogins,
  keepComposerChoices,
  offeredHome,
  onActiveAccount,
  onlyProvider,
  settingsResult,
} from './agent-settings.js'

const secret = 'fake-agent-private-value'
it('allows a provider name alone for installs and updates', () => {
  expect(onlyProvider({ provider: 'grok' })).toEqual({ provider: 'grok', columns: 80, rows: 24 })
  for (const field of ['agent', 'command', 'path', 'env', 'columns'])
    expect(() => onlyProvider({ provider: 'grok', [field]: secret })).toThrow()
})

const account = { provider: 'codex', id: 'default', label: 'Personal', managed: false }
const extra = { apiKey: secret, authToken: secret, environment: { FAKE: secret } }
const examples = {
  'accounts.detect': { found: [{ provider: 'codex', home: '/test', label: 'Test', ...extra }] },
  'accounts.create': { account: { ...account, ...extra } },
  'accounts.rename': { account: { ...account, ...extra } },
  'accounts.pool': { provider: 'codex', accounts: [], windows: [] },
  'auth.startLogin': { loginId: 'job', authUrl: 'https://example.invalid/?token=' + secret },
  'auth.useApiKey': { signedIn: true, plan: secret },
  'providers.launch': { terminalId: 'term' },
  'providers.install': { terminalId: 'term' },
  'providers.update': { terminalId: 'term' },
  'providers.updates': {
    updates: [
      {
        provider: 'codex',
        displayName: 'Test',
        updateAvailable: false,
        canUpdate: false,
        updateUrl: 'https://example.invalid/' + secret,
        error: secret,
        ...extra,
      },
    ],
  },
  'providers.accountContextSettings': { accounts: [] },
  'providers.updateAccountContextSettings': { accounts: [] },
  'providers.accountRuntimeSettings': { accounts: [] },
  'providers.updateAccountRuntimeSetting': { accounts: [] },
} satisfies Partial<Record<MethodName, unknown>>
it.each([...agentMethods])('does not forward private fields in %s', (method) => {
  const result = { ...extra, ...Object.entries(examples).find(([name]) => name === method)?.[1] }
  expect(JSON.stringify(settingsResult(method, result))).not.toContain(secret)
})

it('checks the live offer, provider and exact path only for brought folders', () => {
  const input = {
    provider: 'codex',
    label: 'Team',
    home: { kind: 'existing', path: '/team' },
  } as const
  const detect = vi.fn(() => [{ provider: 'codex' as const, label: 'Team', home: '/team' }])
  expect(offeredHome({ ...input, home: { kind: 'managed' } }, detect)).toEqual({ kind: 'managed' })
  expect(detect).not.toHaveBeenCalled()
  expect(offeredHome(input, detect)).toEqual(input.home)
  expect(() => offeredHome({ ...input, provider: 'grok' }, detect)).toThrow()
  expect(() =>
    offeredHome({ ...input, home: { kind: 'existing', path: '/team/other' } }, detect),
  ).toThrow()
  expect(() => offeredHome(input, () => [])).toThrow()
})

it('keeps only the latest settings for each account across a provider change', () => {
  const first = { provider: 'grok', approval: 'ask', model: 'one', effort: 'low' } as const
  const next = {
    provider: 'codex',
    accountId: 'team',
    approval: 'auto',
    model: 'two',
    serviceTier: 'fast',
  } as const
  const combined = keepComposerChoices(first, next)
  expect(combined).toEqual({ ...next, perSource: [first] })
  expect(keepComposerChoices(combined, { ...first, effort: 'high' })).toEqual({
    ...first,
    effort: 'high',
    perSource: [next],
  })
})
it('reattaches a pending login only on the initiating phone and account', () => {
  const pending = new PhoneLogins()
  const handle = pending.remember('a', 'cli', 'team', secret)
  expect(handle).not.toContain(secret)
  expect(pending.pending('a', 'cli', 'team')).toBe(handle)
  expect(pending.pending('a', 'cli', 'default')).toBeUndefined()
  expect(pending.pending('b', 'cli', 'team')).toBeUndefined()
  expect(() => pending.resolve('b', 'cli', 'team', handle)).toThrow()
  expect(pending.resolve('a', 'cli', 'team', handle)).toBe(secret)
  pending.end('cli', 'team', 'previous')
  expect(pending.pending('a', 'cli', 'team')).toBe(handle)
  pending.end('cli', 'team', secret)
  expect(pending.pending('a', 'cli', 'team')).toBeUndefined()
})
it('allows a named installation target but no extra install instructions', () => {
  expect(onlyProvider({ provider: 'acp', agent: 'demo' }, true)).toMatchObject({ agent: 'demo' })
  expect(() => onlyProvider({ provider: 'acp', agent: 'demo', command: 'ignored' }, true)).toThrow()
})

it('names the account a new chat starts on where the desktop’s choice names none', () => {
  const active = (provider: string) => (provider === 'claude-code' ? 'personal' : 'default')
  const mac = { provider: 'claude-code', model: 'opus', approval: 'full' } as const
  expect(onActiveAccount(mac, active)).toEqual({ ...mac, accountId: 'personal' })
  // A phone's names one, and an agent's or a provider's with a single account has none.
  const team = { ...mac, accountId: 'default' }
  expect(onActiveAccount(team, active)).toBe(team)
  const agent = { provider: 'acp', agent: 'kimi', approval: 'ask' } as const
  expect(onActiveAccount(agent, () => 'other')).toBe(agent)
  const single = { provider: 'antigravity', approval: 'ask' } as const
  expect(onActiveAccount(single, active)).toBe(single)
  expect(onActiveAccount(null, active)).toBeNull()
})

it('respects a new active account without carrying full access to an unconfigured account', () => {
  const first = {
    provider: 'codex',
    accountId: 'default',
    model: 'test',
    approval: 'full',
  } as const
  const changed = activeComposerChoice(first, { provider: 'codex', accountId: 'work' })
  expect(changed).toMatchObject({ accountId: 'work', approval: 'ask', model: 'test' })
  expect(activeComposerChoice(changed, { provider: 'codex', accountId: 'default' })).toMatchObject(
    first,
  )
  expect(activeComposerChoice(changed, { provider: 'grok', accountId: 'work' })).toBe(changed)
})

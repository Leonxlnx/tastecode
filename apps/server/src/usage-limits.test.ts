import { describe, expect, it } from 'vitest'
import type {
  AccountId,
  ProviderAccount,
  ProviderLimit,
  ProviderLimitSource,
} from '@harness/contracts'
import { accountPool, type PoolMember } from './account-pool.js'
import { usageLimitsAnswer, type UsageLimitsProvider } from './usage-limits.js'

const NOW = Date.UTC(2026, 11, 9, 6, 0)
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const session = (usedPercent: number, resetsIn = 2 * HOUR): ProviderLimit => ({
  id: 'five_hour',
  label: 'Session',
  usedPercent,
  windowMinutes: 5 * 60,
  resetsAt: NOW + resetsIn,
})
const weekly = (usedPercent: number, resetsIn = 30 * HOUR): ProviderLimit => ({
  id: 'seven_day',
  label: 'Weekly',
  usedPercent,
  windowMinutes: 7 * 24 * 60,
  resetsAt: NOW + resetsIn,
})

const ready = (
  limits: ProviderLimit[],
  checkedAgo = 4 * MINUTE,
): Extract<ProviderLimitSource, { status: 'ready' }> => ({
  provider: 'claude-code',
  status: 'ready',
  limits,
  checkedAt: NOW - checkedAgo,
})

type Member = {
  id: AccountId
  label: string
  source?: ProviderLimitSource | undefined
  signedIn?: boolean | undefined
  email?: string
}

/** A provider's accounts as the orchestrator hands them over: the pool plus each account's held values. */
function provider(
  members: Member[],
  id: 'claude-code' | 'codex' = 'claude-code',
): UsageLimitsProvider {
  const poolMembers: PoolMember[] = members.map((member) => {
    const account: ProviderAccount =
      member.id === 'default'
        ? { id: member.id, provider: id, label: member.label, managed: false }
        : {
            id: member.id,
            provider: id,
            label: member.label,
            managed: true,
            home: `C:\\data\\accounts\\${member.id}`,
            ...(member.email ? { email: member.email } : {}),
          }
    return { account, source: member.source, weights: undefined }
  })
  return {
    provider: id,
    name: id === 'codex' ? 'Codex' : 'Claude Code',
    pool: accountPool(id, poolMembers, NOW),
    held: new Map(
      members.map((member) => [member.id, { source: member.source, signedIn: member.signedIn }]),
    ),
  }
}

describe('usage_limits answer', () => {
  it("names the chat's account and each held window with its share, reset and age", () => {
    const answer = usageLimitsAnswer({
      chat: { provider: 'claude-code', accountId: 'default' },
      providers: [
        provider([
          { id: 'default', label: 'Default', source: ready([session(42), weekly(61)]) },
          { id: 'work', label: 'Work', source: ready([session(5)], 70 * MINUTE) },
        ]),
      ],
      now: NOW,
    })
    expect(answer.chat).toEqual({
      provider: 'claude-code',
      agent: 'Claude Code',
      account: 'Default',
    })
    expect(answer.providers).toHaveLength(1)
    const [claude] = answer.providers
    expect(claude!.accounts[0]).toEqual({
      name: 'Default',
      this_chat: true,
      room: 'has room',
      windows: [
        {
          name: 'Session',
          used_percent: 42,
          window: '5 h',
          resets_in: '2 h',
          resets_at: new Date(NOW + 2 * HOUR).toISOString(),
        },
        {
          name: 'Weekly',
          used_percent: 61,
          window: '7 d',
          resets_in: '1 d 6 h',
          resets_at: new Date(NOW + 30 * HOUR).toISOString(),
        },
      ],
      read: '4 min ago',
    })
    expect(claude!.accounts[1]).toMatchObject({
      name: 'Work',
      room: 'has room',
      read: '1 h 10 min ago',
    })
    expect(claude!.accounts[1]).not.toHaveProperty('this_chat')
  })

  it("says when the pool would start new work on another account than the chat's", () => {
    const answer = usageLimitsAnswer({
      chat: { provider: 'claude-code', accountId: 'default' },
      providers: [
        provider([
          { id: 'default', label: 'Default', source: ready([session(100), weekly(50, 60 * HOUR)]) },
          { id: 'work', label: 'Work', source: ready([session(10), weekly(20, 40 * HOUR)]) },
        ]),
      ],
      now: NOW,
    })
    expect(answer.providers[0]).toMatchObject({ recommended: 'Work' })
    expect(answer.providers[0]!.accounts[0]).toMatchObject({
      room: 'at its limit',
      resets_in: '2 h',
    })
    expect(answer.chat).toMatchObject({ another_account_recommended: 'Work' })
  })

  it('recommends no account that is at or nearly at a limit, though the pool ranks it first', () => {
    const answer = usageLimitsAnswer({
      chat: { provider: 'claude-code', accountId: 'default' },
      providers: [
        provider([
          { id: 'default', label: 'Default', source: ready([session(30)]) },
          { id: 'work', label: 'Work', source: ready([session(98), weekly(20, 3 * HOUR)]) },
        ]),
      ],
      now: NOW,
    })
    expect(answer.providers[0]).not.toHaveProperty('recommended')
    expect(answer.providers[0]!.accounts[1]).toMatchObject({ name: 'Work', room: 'nearly full' })
    expect(answer.chat).not.toHaveProperty('another_account_recommended')
  })

  it('says so when no reading is held yet, and gives no windows', () => {
    const answer = usageLimitsAnswer({
      chat: { provider: 'claude-code', accountId: 'default' },
      providers: [provider([{ id: 'default', label: 'Default' }])],
      now: NOW,
    })
    expect(answer.providers[0]!.accounts).toEqual([
      { name: 'Default', this_chat: true, room: 'not read yet' },
    ])
    expect(answer.providers[0]).not.toHaveProperty('recommended')
    expect(answer.chat).not.toHaveProperty('another_account_recommended')
  })

  it('marks a signed-out account and never recommends it', () => {
    const answer = usageLimitsAnswer({
      chat: { provider: 'claude-code', accountId: 'default' },
      providers: [
        provider([
          { id: 'default', label: 'Default', source: ready([session(99)]) },
          {
            id: 'work',
            label: 'Work',
            source: ready([session(1), weekly(1, 2 * HOUR)]),
            signedIn: false,
          },
        ]),
      ],
      now: NOW,
    })
    const work = answer.providers[0]!.accounts[1]!
    expect(work).toMatchObject({ name: 'Work', room: 'signed out' })
    expect(answer.providers[0]!.recommended).not.toBe('Work')
    expect(answer.chat).not.toHaveProperty('another_account_recommended')
  })

  it('tells a provider that reports no plan limits apart from one not read yet', () => {
    const unsupported: ProviderLimitSource = {
      provider: 'codex',
      status: 'unavailable',
      reason: 'unsupported',
    }
    const noPlan: ProviderLimitSource = {
      provider: 'codex',
      status: 'unavailable',
      reason: 'noPlan',
    }
    const answer = usageLimitsAnswer({
      chat: { provider: 'claude-code', accountId: 'default' },
      providers: [
        provider([{ id: 'default', label: 'Default', source: ready([session(10)]) }]),
        provider([{ id: 'default', label: 'Default', source: unsupported }], 'codex'),
      ],
      now: NOW,
    })
    expect(answer.providers[1]).toEqual({
      provider: 'codex',
      name: 'Codex',
      accounts: [{ name: 'Default', room: 'reports no plan limits' }],
    })
    const plain = usageLimitsAnswer({
      chat: { provider: 'codex', accountId: 'default' },
      providers: [provider([{ id: 'default', label: 'Default', source: noPlan }], 'codex')],
      now: NOW,
    })
    expect(plain.providers[0]!.accounts[0]).toEqual({
      name: 'Default',
      this_chat: true,
      room: 'no plan with limits',
    })
  })

  it('keeps the last values of a failed read, marked stale, and says when a window reset since', () => {
    const answer = usageLimitsAnswer({
      chat: { provider: 'claude-code', accountId: 'default' },
      providers: [
        provider([
          {
            id: 'default',
            label: 'Default',
            source: { ...ready([session(80, -10 * MINUTE)]), stale: true },
          },
        ]),
      ],
      now: NOW,
    })
    expect(answer.providers[0]!.accounts[0]).toMatchObject({
      stale: true,
      windows: [{ name: 'Session', used_percent: 80, resets_in: 'reset since this reading' }],
    })
  })

  it('reveals no account id, folder or email, only the labels', () => {
    const answer = usageLimitsAnswer({
      chat: { provider: 'claude-code', accountId: 'acct-7f3a' },
      providers: [
        provider([
          { id: 'default', label: 'Default', source: ready([session(10)]) },
          {
            id: 'acct-7f3a',
            label: 'Work',
            source: ready([session(10)]),
            email: 'leon@example.test',
          },
        ]),
      ],
      now: NOW,
    })
    const text = JSON.stringify(answer)
    expect(text).not.toContain('acct-7f3a')
    expect(text).not.toContain('example.test')
    expect(text).not.toContain('accounts\\\\')
    expect(answer.chat.account).toBe('Work')
  })
})

import { describe, expect, it } from 'vitest'
import type { PoolAccount, PoolWindow } from '@harness/contracts'
import {
  accountRoom,
  pickHelperAccount,
  type HelperAccount,
  type HelperAccountRequest,
} from './subagent-account.js'

const NOW = 1_000_000_000
const HOUR = 60 * 60 * 1000

const session = (usedPercent: number, resetsAt = NOW + 2 * HOUR): PoolWindow => ({
  id: 'five_hour',
  label: 'Session',
  kind: 'session',
  usedPercent,
  resetsAt,
})
const weekly = (usedPercent: number, resetsAt = NOW + 48 * HOUR): PoolWindow => ({
  id: 'seven_day',
  label: 'Weekly',
  kind: 'weekly',
  usedPercent,
  resetsAt,
})

function account(
  accountId: string,
  windows: PoolWindow[] = [session(10), weekly(10)],
  extra: Omit<Partial<HelperAccount>, 'pool'> & { pool?: Partial<PoolAccount> } = {},
): HelperAccount {
  const { pool, ...rest } = extra
  return {
    pool: {
      accountId,
      label: accountId[0]!.toUpperCase() + accountId.slice(1),
      status: 'ready',
      windows,
      atLimit: windows.some((window) => window.usedPercent >= 100),
      ...pool,
    },
    running: 0,
    ...rest,
  }
}

const pick = (request: Partial<HelperAccountRequest> & { accounts: HelperAccount[] }) =>
  pickHelperAccount({ home: 'default', mode: 'spread', now: NOW, ...request })

describe('accountRoom', () => {
  it('reads how full an account is from its held windows', () => {
    expect(accountRoom(account('a', [session(10), weekly(20)]).pool, NOW)).toBe('free')
    expect(accountRoom(account('a', [session(85)]).pool, NOW)).toBe('near')
    expect(accountRoom(account('a', [weekly(90)]).pool, NOW)).toBe('near')
    expect(accountRoom(account('a', [session(97)]).pool, NOW)).toBe('nearly_full')
    expect(accountRoom(account('a', [weekly(95)]).pool, NOW)).toBe('nearly_full')
    expect(accountRoom(account('a', [weekly(100)]).pool, NOW)).toBe('full')
    expect(accountRoom(account('a', [], { pool: { status: 'unknown' } }).pool, NOW)).toBe('unknown')
  })

  it('counts a window whose reset has passed as empty', () => {
    expect(accountRoom(account('a', [session(100, NOW - 1), weekly(20)]).pool, NOW)).toBe('free')
    expect(accountRoom(account('a', [session(100, undefined)]).pool, NOW)).toBe('full')
  })
})

describe('pickHelperAccount', () => {
  it('keeps the home account with "same", with one account, and when pinned to it', () => {
    const full = account('default', [session(100)])
    const roomy = account('work')
    for (const request of [
      { mode: 'same' as const, accounts: [full, roomy] },
      { accounts: [full] },
      { accounts: [] },
      { pinned: true, accounts: [full, roomy] },
    ])
      expect(pick(request)).toEqual({ kind: 'account', accountId: 'default', placed: false })
  })

  it("keeps a lone sub-agent on the chat's account while it has room", () => {
    expect(pick({ accounts: [account('default'), account('work')] })).toEqual({
      kind: 'account',
      accountId: 'default',
      placed: true,
    })
    expect(pick({ home: 'work', accounts: [account('default'), account('work')] })).toMatchObject({
      accountId: 'work',
    })
  })

  it("moves it when the chat's account is near its limit and another has room", () => {
    const accounts = [account('default', [session(88), weekly(30)]), account('work')]
    expect(pick({ accounts })).toMatchObject({ accountId: 'work', placed: true })
    // Another account near its limit too is no better: the chat's goes first.
    const bothNear = [account('default', [session(88)]), account('work', [weekly(92)])]
    expect(pick({ accounts: bothNear })).toMatchObject({ accountId: 'default' })
  })

  it('never picks an account that is full, nearly full, gone, signed out or lacks the model', () => {
    const accounts = [
      account('default', [session(97)]),
      account('full', [weekly(100)]),
      account('gone', [], { pool: { status: 'unavailable' } }),
      account('out', undefined, { signedIn: false }),
      account('nomodel', undefined, { offersModel: false }),
      account('last', [session(60)]),
    ]
    expect(pick({ accounts })).toMatchObject({ accountId: 'last' })
  })

  it('skips the accounts this sub-agent already failed on', () => {
    const accounts = [account('default'), account('work'), account('spare')]
    expect(pick({ accounts, tried: new Set(['default']) })).toMatchObject({ accountId: 'work' })
    expect(pick({ accounts, tried: new Set(['default', 'work']) })).toMatchObject({
      accountId: 'spare',
    })
  })

  it('spreads sub-agents running at once over the accounts with room', () => {
    const accounts = [account('default'), account('work'), account('spare')]
    const running = (counts: Record<string, number>) =>
      accounts.map((entry) => ({ ...entry, running: counts[entry.pool.accountId] ?? 0 }))
    expect(pick({ accounts: running({}) })).toMatchObject({ accountId: 'default' })
    expect(pick({ accounts: running({ default: 1 }) })).toMatchObject({ accountId: 'work' })
    expect(pick({ accounts: running({ default: 1, work: 1 }) })).toMatchObject({
      accountId: 'spare',
    })
    // All equal again: back to the chat's account.
    expect(pick({ accounts: running({ default: 1, spare: 1, work: 1 }) })).toMatchObject({
      accountId: 'default',
    })
    // An account near its limit takes none while others have room.
    const near = [account('default'), account('work', [session(90)])]
    expect(
      pick({ accounts: near.map((entry, i) => ({ ...entry, running: i === 0 ? 3 : 0 })) }),
    ).toMatchObject({ accountId: 'default' })
  })

  it('uses an account without readings after those with room, before one near its limit', () => {
    const unread = account('fresh', [], { pool: { status: 'unknown' } })
    expect(pick({ accounts: [account('default'), unread] })).toMatchObject({
      accountId: 'default',
    })
    expect(pick({ accounts: [{ ...account('default'), running: 1 }, unread] })).toMatchObject({
      accountId: 'default',
    })
    expect(pick({ accounts: [account('default', [session(90)]), unread] })).toMatchObject({
      accountId: 'fresh',
    })
  })

  it('among other accounts, uses the allowance that refills first, then the most room', () => {
    const home = account('default', [session(99)])
    const later = account('later', [weekly(10, NOW + 72 * HOUR)])
    const sooner = account('sooner', [weekly(60, NOW + 5 * HOUR)])
    expect(pick({ accounts: [home, later, sooner] })).toMatchObject({ accountId: 'sooner' })
    const small = account('small', [session(40)], { pool: { weights: { session: 1 } } })
    const big = account('big', [session(60)], { pool: { weights: { session: 5 } } })
    expect(pick({ accounts: [home, small, big] })).toMatchObject({ accountId: 'big' })
  })

  it('says why no account can take it, and when the first one can again', () => {
    const choice = pick({
      accounts: [
        account('default', [session(100, NOW + 3 * HOUR), weekly(40)]),
        // Both windows block it: it takes work again only once the later one resets.
        account('work', [session(98, NOW + HOUR), weekly(96, NOW + 30 * HOUR)]),
        account('out', undefined, { signedIn: false }),
      ],
    })
    expect(choice).toEqual({
      kind: 'none',
      full: ['Default', 'Work'],
      signedOut: ['Out'],
      noModel: [],
      nextResetAt: NOW + 3 * HOUR,
    })
    expect(
      pick({
        accounts: [account('default', [weekly(100, undefined)]), account('work', [session(99)])],
      }),
    ).toEqual({
      kind: 'none',
      full: ['Default', 'Work'],
      signedOut: [],
      noModel: [],
      nextResetAt: NOW + 2 * HOUR,
    })
  })
})

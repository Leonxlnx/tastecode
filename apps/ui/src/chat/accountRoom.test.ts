import type { Agent, AgentAccount } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { otherAccounts, roomElsewhere } from './accountRoom'

const account = (id: string, over: Partial<AgentAccount> = {}): AgentAccount => ({
  id,
  builtIn: id === 'default',
  signedIn: true,
  limits: [],
  standing: 'ready',
  ...over,
})

const agent = (accounts: AgentAccount[], over: Partial<Agent> = {}): Agent => ({
  id: 'claude-code',
  name: 'Claude Code',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts,
  ...over,
})

describe('the other account a failed chat could carry on in', () => {
  const full = account('default', { standing: 'held', email: 'me@example.com' })
  const work = account('work', { email: 'work@example.com' })

  it('is the signed-in account with room when the chat’s own is full', () => {
    const agents = [agent([full, work])]
    expect(roomElsewhere(agents, 'claude-code', 'default')?.account.id).toBe('work')
    // A spent week counts as full too.
    const spent = [agent([{ ...full, standing: 'spent' }, work])]
    expect(roomElsewhere(spent, 'claude-code', 'default')?.account.id).toBe('work')
  })

  it('takes the account in use when the chat names none', () => {
    expect(roomElsewhere([agent([full, work])], 'claude-code', undefined)?.account.id).toBe('work')
    const onWork = [agent([full, { ...work, standing: 'held' }], { active: 'work' })]
    expect(roomElsewhere(onWork, 'claude-code', undefined)).toBeUndefined()
  })

  it('offers nothing while the chat’s own account has room or is not read', () => {
    for (const standing of ['ready', 'unknown', 'off'] as const)
      expect(
        roomElsewhere([agent([{ ...full, standing }, work])], 'claude-code', 'default'),
      ).toBeUndefined()
  })

  it('offers nothing when no other account is signed in with room', () => {
    for (const other of [
      { ...work, standing: 'held' as const },
      { ...work, standing: 'unknown' as const },
      { ...work, signedIn: false, standing: 'off' as const },
      { ...work, signedIn: null, standing: 'ready' as const },
    ])
      expect(roomElsewhere([agent([full, other])], 'claude-code', 'default')).toBeUndefined()
    expect(roomElsewhere([agent([full])], 'claude-code', 'default')).toBeUndefined()
  })

  it('looks only at the chat’s own agent', () => {
    const other = agent([account('default'), account('spare')], { id: 'codex', name: 'Codex' })
    expect(roomElsewhere([agent([full]), other], 'claude-code', 'default')).toBeUndefined()
    expect(roomElsewhere([agent([full, work]), other], 'codex', 'default')).toBeUndefined()
  })

  it('prefers the account in use, then the agent’s order', () => {
    const spare = account('spare')
    const agents = [agent([full, work, spare], { active: 'spare', chosen: 'spare' })]
    expect(roomElsewhere(agents, 'claude-code', 'default')?.account.id).toBe('spare')
    const inOrder = [agent([full, work, spare])]
    expect(roomElsewhere(inOrder, 'claude-code', 'default')?.account.id).toBe('work')
  })

  it('offers the account whose week ends first, so what it has left is not lost', () => {
    const now = Date.UTC(2026, 11, 22)
    const day = 86_400_000
    const week = (percent: number, days: number) => ({
      limits: [
        {
          id: 'weekly',
          label: 'Weekly',
          kind: 'week' as const,
          percent,
          resetsAt: now + days * day,
        },
      ],
    })
    const pick = (accounts: AgentAccount[], over: Partial<Agent> = {}) =>
      roomElsewhere([agent([full, ...accounts], over)], 'claude-code', 'default', now)?.account.id
    const late = account('late', week(10, 6))
    const soon = account('soon', week(60, 1))
    expect(pick([late, soon])).toBe('soon')
    // Also before the account in use, which only decides between equals.
    expect(pick([late, soon], { active: 'late' })).toBe('soon')
    // One with next to nothing left would stop again at once.
    expect(pick([account('nearly', week(98, 1)), late])).toBe('late')
    expect(pick([account('nearly', week(98, 1))])).toBe('nearly')
    // A week that has started over since it was read, or none at all, has nothing to lose yet.
    expect(pick([account('over', week(90, -1)), late])).toBe('late')
    expect(pick([account('metered', { metered: true }), late])).toBe('late')
  })
})

describe('the accounts a chat at its limit can switch to', () => {
  const own = account('default', { standing: 'held' })
  const ids = (accounts: AgentAccount[]) =>
    otherAccounts(agent(accounts), 'default').map((one) => one.id)

  it('puts those with room first, and one at its limit after them, the next back first', () => {
    const late = account('late', { standing: 'spent', until: 9_000 })
    const soon = account('soon', { standing: 'held', until: 5_000 })
    const unread = account('unread', { standing: 'unknown' })
    expect(ids([own, late, soon, unread, account('work')])).toEqual([
      'unread',
      'work',
      'soon',
      'late',
    ])
  })

  it('offers none where every other one is at its limit, signed out or not known to be signed in', () => {
    expect(ids([own])).toEqual([])
    expect(
      ids([
        own,
        account('full', { standing: 'held' }),
        account('gone', { signedIn: false, standing: 'off' }),
        account('unsure', { signedIn: null }),
      ]),
    ).toEqual([])
  })
})

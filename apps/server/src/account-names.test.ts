import type { ProviderAccount } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { accountNames } from './account-names.js'

const account = (id: string, label: string, more: Partial<ProviderAccount> = {}) =>
  ({
    id,
    provider: 'codex',
    label,
    managed: id !== 'default',
    ...(id === 'default' ? {} : { home: `/accounts/${id}` }),
    ...more,
  }) satisfies ProviderAccount

const names = (...accounts: ProviderAccount[]) => [...accountNames('codex', accounts).values()]

describe('what accounts are called', () => {
  it('goes by the name the person gave it', () => {
    expect(
      names(
        account('default', 'Private', { email: 'mira@example.com' }),
        account('two', 'Work', { email: 'mira@work.example' }),
      ),
    ).toEqual(['Private', 'Work'])
  })

  it('never says only "Default" or a number where something tells the account', () => {
    expect(
      names(
        account('default', 'Default', { email: 'mira@example.com', plan: 'Pro' }),
        account('two', 'Account 2', { plan: 'Plus' }),
        account('three', 'Account 3'),
      ),
    ).toEqual(['mira', 'Plus', 'Account 3'])
  })

  it('says the plan too, or the label, where two would be called the same', () => {
    expect(
      names(
        account('default', 'Default', { email: 'mira@example.com', plan: 'Pro' }),
        account('two', 'Account 2', { email: 'Mira@work.example', plan: 'Plus' }),
        account('three', 'Account 3', { plan: 'Pro' }),
        account('four', 'Account 4', { plan: 'Pro' }),
      ),
    ).toEqual(['mira (Pro)', 'Mira (Plus)', 'Account 3', 'Account 4'])
    expect(
      names(
        account('default', 'Default', { email: 'work@example.com' }),
        account('two', 'Work', { email: 'other@example.com' }),
      ),
    ).toEqual(['Default', 'Work'])
  })

  it('never says a whole address, which agents would read', () => {
    const same = [
      account('default', 'Default', { email: 'mira@example.com' }),
      account('two', 'Account 2', { email: 'mira@work.example' }),
      account('three', 'Account 3', { email: 'sam@example.com', plan: 'Pro' }),
    ]
    expect(names(...same).join()).not.toContain('@')
    expect(names(...same)).toEqual(['Default', 'Account 2', 'sam'])
  })
})

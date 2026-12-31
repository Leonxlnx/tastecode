import {
  DEFAULT_ACCOUNT_ID,
  type AccountId,
  type ProviderAccount,
  type ProviderId,
} from '@harness/contracts'
import { currentPlanName } from './plan-names.js'

/** What the default account is called until the person names it. */
export const DEFAULT_LABEL = 'Default'

/** The name the person gave the account; none for the labels the app makes up itself. */
function givenName(account: ProviderAccount): string | undefined {
  if (account.id === DEFAULT_ACCOUNT_ID && account.label === DEFAULT_LABEL) return undefined
  return /^Account \d+$/.test(account.label) ? undefined : account.label
}

/**
 * What a provider's accounts are called wherever one is spoken of: the name the person gave it,
 * else the first part of its address, else its plan. "Default" and "Account 2" say nothing of
 * which one is meant, so they stand only where nothing else is known. Two accounts are never
 * called the same: the plan is then said too, and a label that is taken stays the label.
 *
 * Agents read these names, each of them those of every provider: a whole address is never one.
 */
export function accountNames(
  provider: ProviderId,
  accounts: readonly ProviderAccount[],
): Map<AccountId, string> {
  const ways = accounts.map((account) => {
    const given = givenName(account)
    if (given !== undefined) return [given]
    const address = account.email?.replace(/@.*$/, '')
    const plan = account.plan && currentPlanName(provider, account.plan)
    return [address, address && plan && `${address} (${plan})`, plan, account.label].flatMap(
      (one) => one || [],
    )
  })
  const key = (name: string) => name.toLocaleLowerCase()
  return new Map(
    accounts.map((account, at) => {
      const taken = (name: string) =>
        ways.some((others, other) => other !== at && others.some((one) => key(one) === key(name)))
      const name = ways[at]!.find((one) => !taken(one))
      return [account.id, name ?? account.label]
    }),
  )
}

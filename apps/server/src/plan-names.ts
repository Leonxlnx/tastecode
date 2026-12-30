import { claudePlanName } from '@harness/adapter-claude-code/account-home'
import type { ProviderId } from '@harness/contracts'

/**
 * What a plan is called today, as each adapter knows its vendor's renames. A label saved before a
 * rename is read through this, so the same plan is not taken for another account's.
 */
const PLAN_NAMES = new Map<ProviderId, (plan: string) => string>([['claude-code', claudePlanName]])

export function currentPlanName(provider: ProviderId, plan: string): string {
  return PLAN_NAMES.get(provider)?.(plan) ?? plan
}

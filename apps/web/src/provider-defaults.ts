import type { AccountId, ApprovalMode, ProviderId } from '@harness/contracts'
import { AccountIdSchema, DEFAULT_ACCOUNT_ID, ProviderIdSchema } from '@harness/contracts/ids'
import { isCustomModelChoice, type ModelChoice } from './model-catalog.js'

/**
 * The model and the reasoning effort a new chat on one provider starts with,
 * each when the user pinned it. Without a model a new chat keeps the last
 * model used there; without an effort it keeps the last effort. A stored
 * entry names at least one of them.
 */
export type ProviderDefault = { model?: string | undefined; effort?: string | undefined }

/**
 * Where a default for new chats is kept: under the provider for its default
 * account, under `provider@account` for a further one. A further account
 * without its own value follows its provider's (`scopedDefault`).
 */
export type DefaultsScope = ProviderId | `${ProviderId}@${string}`

export function defaultsScope(provider: ProviderId, accountId?: AccountId): DefaultsScope {
  return accountId === undefined || accountId === DEFAULT_ACCOUNT_ID
    ? provider
    : `${provider}@${accountId}`
}

/** A stored key that names a provider, or a provider and one of its further accounts. */
export function isDefaultsScope(key: string): key is DefaultsScope {
  const [provider, accountId, ...rest] = key.split('@')
  if (rest.length > 0 || !ProviderIdSchema.safeParse(provider).success) return false
  return accountId === undefined || AccountIdSchema.safeParse(accountId).success
}

/** The account's own value, else its provider's. */
export function scopedDefault<T>(
  values: Partial<Record<DefaultsScope, T>>,
  provider: ProviderId,
  accountId?: AccountId,
): T | undefined {
  return values[defaultsScope(provider, accountId)] ?? values[provider]
}

export type ProviderDefaults = Partial<Record<DefaultsScope, ProviderDefault>>

export const PROVIDER_DEFAULTS_KEY = 'harness.providerDefaults'

export function readProviderDefaults() {
  const defaults: ProviderDefaults = {}
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PROVIDER_DEFAULTS_KEY) ?? '{}')
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return defaults
    for (const [scope, entry] of Object.entries(stored)) {
      if (!isDefaultsScope(scope) || typeof entry !== 'object' || entry === null) continue
      const { model, effort } = entry as Record<string, unknown>
      const pin: ProviderDefault = {
        ...(typeof model === 'string' && model.length > 0 ? { model } : {}),
        ...(typeof effort === 'string' && effort.length > 0 ? { effort } : {}),
      }
      if (pin.model === undefined && pin.effort === undefined) continue
      defaults[scope] = pin
    }
  } catch {
    // Unreadable storage leaves every provider on its last used model.
  }
  return defaults
}

/**
 * The provider's own catalog models the picker shows. Custom ids, agent
 * sources and the catalogless "Provider default" stand-in cannot be pinned:
 * none of them names a model the provider listed. `accountId` narrows rows
 * listed per account to that account's plan; a row naming none is the default's.
 */
export function pinnableModels(
  choices: readonly ModelChoice[],
  provider: ProviderId,
  hidden: ReadonlySet<string> = new Set(),
  accountId?: AccountId,
): ModelChoice[] {
  return choices.filter(
    (choice) =>
      choice.provider === provider &&
      !choice.agent &&
      !isCustomModelChoice(choice) &&
      choice.model.id.length > 0 &&
      !hidden.has(choice.key) &&
      (accountId === undefined || (choice.accountId ?? DEFAULT_ACCOUNT_ID) === accountId),
  )
}

export function pinnedModelChoice(
  choices: readonly ModelChoice[],
  provider: ProviderId,
  pin: ProviderDefault | undefined,
  hidden?: ReadonlySet<string>,
  accountId?: AccountId,
): ModelChoice | undefined {
  if (pin?.model === undefined) return undefined
  return pinnableModels(choices, provider, hidden, accountId).find(
    (choice) => choice.model.id === pin.model,
  )
}

/**
 * The access a new chat on this provider starts with. A remembered
 * auto-review falls back to full access where the engine has no reviewer,
 * which is what the session would actually get.
 */
export function providerApprovalDefault(
  stored: ApprovalMode | undefined,
  autoReview: boolean,
): ApprovalMode {
  if (stored === 'auto-review' && !autoReview) return 'full'
  return stored ?? (autoReview ? 'auto-review' : 'full')
}

export function writeProviderDefaults(defaults: ProviderDefaults): void {
  try {
    if (Object.keys(defaults).length === 0) localStorage.removeItem(PROVIDER_DEFAULTS_KEY)
    else localStorage.setItem(PROVIDER_DEFAULTS_KEY, JSON.stringify(defaults))
  } catch {
    // A lost pin falls back to the last model used, which is still a working chat.
  }
}

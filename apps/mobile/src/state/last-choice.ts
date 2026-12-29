import type { ApprovalMode, ComposerDefaults } from '@harness/contracts'
import { catalog, connection } from './app'
import type { SourceRef } from './catalog'

type Change = {
  /** Comes with its model: the one before belonged to another source. */
  source?: SourceRef
  model?: string | undefined
  effort?: string | undefined
  /** null: the standard speed. */
  serviceTier?: string | null | undefined
  approval?: ApprovalMode
}

/** Picked without a connection: told to that computer once it is back. */
let waiting: { owner: string; next: ComposerDefaults } | undefined
let listening = false

/**
 * Tells the computer what was picked, as the desktop does with its own picks: the next new
 * chat starts on it, here and there. What the change leaves out stays as it was.
 */
export function shareChoice(change: Change): void {
  const { perSource, ...last } = catalog.defaults.get() ?? { perSource: undefined }
  const source = change.source ?? ('provider' in last ? last : undefined)
  const owner = connection.pairing?.key
  if (!source || !owner) return
  const before: Partial<ComposerDefaults> = last
  const model = change.source ? change.model : (change.model ?? before.model)
  const effort = change.effort ?? before.effort
  const tier =
    change.serviceTier === undefined && !change.source ? before.serviceTier : change.serviceTier
  const next: ComposerDefaults = {
    provider: source.provider,
    ...(source.agent ? { agent: source.agent } : {}),
    ...(source.connectionId ? { connectionId: source.connectionId } : {}),
    ...(source.accountId ? { accountId: source.accountId } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(tier ? { serviceTier: tier } : {}),
    approval: change.approval ?? before.approval ?? 'ask',
  }
  // At once, so the next pick builds on this one and a new chat opened now has it.
  catalog.defaults.set({ ...next, ...(perSource ? { perSource } : {}) })
  if (connection.status.get().phase === 'open') {
    waiting = undefined
    send(next)
    return
  }
  waiting = { owner, next }
  if (listening) return
  listening = true
  connection.onOpen(() => {
    const kept = waiting
    waiting = undefined
    if (kept && kept.owner === connection.pairing?.key) send(kept.next)
  })
}

function send(defaults: ComposerDefaults): void {
  // An older computer keeps none: this phone goes on with its own.
  void connection.request('composer.setDefaults', { defaults }).catch(() => undefined)
}

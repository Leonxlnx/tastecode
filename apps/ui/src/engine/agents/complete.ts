/**
 * Whether the window has the first full roster (`agents.state`'s `complete`): every source
 * looked for, every installed source's sign-in asked (answered, or its tool couldn't say),
 * and the models of every source that may run read (or failed to read). Until then the chat
 * box neither sends nor picks a model, so a message can't go to whichever agent happened to
 * be heard from first. Pure: the service gathers the reads and keeps the answer once it's yes.
 */
import type { Source } from '../core/types'
import { accountKey, type AuthRead } from './state'

export type CompleteInput = {
  known: boolean
  sources: readonly Source[]
  /** Whether the server can tell this source's sign-in (`auth.status`). */
  checkable: (source: Source) => boolean
  accountIds: (source: Source) => readonly string[]
  /** By `accountKey(source, account)`. */
  auth: ReadonlyMap<string, AuthRead>
}

export function rosterComplete(input: CompleteInput): boolean {
  if (!input.known) return false
  for (const source of input.sources) {
    if (source.installed === null) return false
    if (source.installed !== true) continue
    // One that says it's signed out can't be picked: its models aren't waited for.
    let mayRun = source.auth !== 'unauthenticated'
    if (input.checkable(source)) {
      const reads = input
        .accountIds(source)
        .map((account) => input.auth.get(accountKey(source.id, account)))
      if (reads.some((read) => read === undefined)) return false
      mayRun = reads.some((read) => read !== undefined && (!('signedIn' in read) || read.signedIn))
    }
    if (mayRun && source.modelsState === 'loading') return false
  }
  return true
}

/**
 * Acting on a pull request, the window's side of the engine's `pr.*` (engine/prs/service.ts):
 * TasteCode's server merges, reviews, closes and so on through the GitHub CLI. The desktop
 * host only reads pull requests (connect.ts); these are on only with the engine.
 */
import type { PrAction, PrMergeMethod, PrOptions, PrState } from '@yolren/contracts'
import { host, request } from '../../host'

export async function readPr(
  repo: string,
  number: number,
  fresh = false,
): Promise<{ state?: PrState; error?: string }> {
  const { state, error } = await request(
    (id) => ({ type: 'pr.read', id, repo, number, ...(fresh ? { fresh } : {}) }),
    'pr.state',
  )
  return state ? { state } : { error: error ?? 'GitHub didn’t answer.' }
}

export async function actOnPr(
  repo: string,
  number: number,
  action: PrAction,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  const { ok, message, error } = await request(
    (id) => ({ type: 'pr.act', id, repo, number, action }),
    'pr.done',
  )
  return { ok, ...(message ? { message } : {}), ...(error ? { error } : {}) }
}

/** Its branch into a project folder. `branch`: the one the folder is on then. */
export async function checkOutPr(
  cwd: string,
  repo: string,
  number: number,
): Promise<{ ok: boolean; branch?: string; error?: string }> {
  // The designer's demo has no folder to change.
  if (!host.engine) return { ok: true }
  const { ok, branch, error } = await request(
    (id) => ({ type: 'pr.checkout', id, cwd, repo, number }),
    'pr.done',
  )
  return { ok, ...(branch ? { branch } : {}), ...(error ? { error } : {}) }
}

/** What can be picked for a repository's pull requests (Details' menus). */
export async function readPrOptions(
  repo: string,
): Promise<{ options?: PrOptions; error?: string }> {
  const { options, error } = await request((id) => ({ type: 'pr.options', id, repo }), 'pr.choices')
  return options ? { options } : { error: error ?? 'GitHub didn’t answer.' }
}

/** A way to merge as GitHub names it, and what it does, for its menu. */
export const METHOD_WORDS: Record<PrMergeMethod, { label: string; detail: string }> = {
  merge: { label: 'Create a merge commit', detail: 'Every commit, joined by a merge commit' },
  squash: { label: 'Squash and merge', detail: 'One commit with all of its changes' },
  rebase: { label: 'Rebase and merge', detail: 'Its commits, one by one, on top' },
}

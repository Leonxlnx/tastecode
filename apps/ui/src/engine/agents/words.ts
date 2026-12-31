/**
 * Every word the agents half puts in front of you beyond the server's own (an agent's
 * problem, a sign-in's error are shown as the server says them). All here, so they can be
 * read and changed in one place; each says where it comes from. The chat half's are in
 * `../chat/words.ts`.
 */
import type { Agent } from '@yolren/contracts'
import { DEFAULT_ACCOUNT } from '../core/roster'

/** The label a further account is made with on the server (`accounts.create` needs one).
    This interface names an account by the label the user gave it, else by its address
    (agents.ts: nameOf), so this one is never shown. New; the classic client asks you to type
    one. */
export const accountLabel = (n: number) => `Account ${n}`

/** The first `accountLabel` from "Account 2" on that none of `taken` has: the server refuses
    a label another account of the provider has, and after a removal the count of accounts
    names one still in use (with Default, Account 2 and Account 3, removing Account 2 made the
    next one "Account 3" again). */
export function freeAccountLabel(taken: readonly (string | undefined)[]): string {
  const used = new Set(taken.map((label) => label?.trim().toLowerCase()))
  for (let n = 2; ; n += 1) if (!used.has(accountLabel(n).toLowerCase())) return accountLabel(n)
}

/** The label the server gives the default account (orchestrator.ts). */
export const DEFAULT_LABEL = 'Default'

/** An account's label when the user gave it (0.5.1's "Work", "Ultra2", or one renamed
    here); `undefined` for the labels the server and this window make up themselves, so such
    an account goes by its address or plan as before. */
export function givenLabel(id: string, label: string | undefined): string | undefined {
  const name = label?.trim()
  if (!name) return undefined
  if (id === DEFAULT_ACCOUNT && name === DEFAULT_LABEL) return undefined
  if (/^Account \d+$/.test(name)) return undefined
  return name
}

/** What a rename to nothing sends instead (`accounts.rename` needs a label): the label the
    account would have had, which `givenLabel` doesn't count, so it goes back to its address.
    `taken` are the agent's other accounts' labels: one of theirs would be refused. */
export const blankLabel = (id: string, taken: readonly (string | undefined)[]) =>
  id === DEFAULT_ACCOUNT ? DEFAULT_LABEL : freeAccountLabel(taken)

/**
 * Why the chat box can't send with the model it shows. The designer's note was "<model> runs
 * on <agent>, which Yolren can't run yet. Pick a Claude Code model to send."; these keep its
 * shape without naming the app or assuming two agents. New.
 *
 * `why`: `model` when the agent can run but doesn't list this model now; else the agent,
 * for what keeps it from running.
 *
 * `alone`: no agent can take a chat at all (a first start with nothing signed in). Then there
 * is no other model to pick, so the note points at Settings › Agents instead.
 */
export function cantRun(
  model: string,
  agent: string,
  why: 'model' | Pick<Agent, 'installed' | 'problem' | 'accounts'>,
  alone = false,
): string {
  if (why === 'model') return `${agent} doesn’t list ${model} now. Pick another model to send.`
  if (why.installed === false)
    return `${model} runs on ${agent}, which isn’t installed. ${alone ? 'Install it in Settings › Agents to send.' : 'Pick another model to send.'}`
  if (!why.problem && why.accounts.every((account) => account.signedIn === false))
    return `${model} runs on ${agent}, which you’re not signed in to. ${alone ? 'Sign in to it in Settings › Accounts to send.' : 'Pick another model to send.'}`
  return `${model} runs on ${agent}, which can’t run here yet. ${alone ? 'See Settings › Agents.' : 'Pick another model to send.'}`
}

/** Why the chat box shows another access level than the Ask first you chose: the model's
    agent declares it can't ask before it acts, so the chat runs in the most careful mode it
    has. New (S03-09); the Ask first choice comes back with an agent that can ask. */
export const cantAsk = (agent: string) => `${agent} can’t ask first. It runs without asking.`

/** Said while a picture is in the chat box of an agent that takes none (Pi): the message goes
    with the picture's name, and where it is on disk, in its words. New. */
export const noPictures = (agent: string) =>
  `${agent} takes no pictures here. It gets only their names.`

/** Said while a voice message is in the chat box of a model that hears none (another was picked
    since it was recorded): the agent gets the recording as a file, as any other. New. */
export const noVoice = (model: string) =>
  `${model} can’t listen to voice messages. It gets the recording as a file.`

/** Why the chat box can't send when no agent can take a chat at all (none installed, or none
    signed in) and none is named for the model; a button beside it opens Settings › Agents. New (QA round 10, bug 2). */
export const NO_AGENT = 'No agent is set up yet.'

/** Why a chat can't run when this build doesn't offer its agent (an OpenCode chat from an
    older profile in the release edition): the server's words for it (provider-edition.ts),
    with the agent's proper name. New (QA round 10, bug 4). */
export const notInBuildNote = (agent: string) =>
  `${agent} is not part of this build. This chat stays readable.`

/** The one choice of a custom harness that can't list its models: whatever it is set up to
    run. Classic client's words (model-catalog.ts, automaticModel). */
export const PROVIDER_DEFAULT = {
  name: 'Provider default',
  description: 'The model this provider is configured to use',
}
